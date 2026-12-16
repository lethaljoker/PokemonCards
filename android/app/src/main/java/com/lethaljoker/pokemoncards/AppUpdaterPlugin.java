package com.lethaljoker.pokemoncards;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Checks the installed app version and downloads + opens the Android installer
 * for the newest APK. The web page runs the update check against apk/version.json.
 */
@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private volatile boolean downloading = false;

    private File updateDir() {
        return new File(getContext().getCacheDir(), "updates");
    }

    private File apkFile() {
        return new File(updateDir(), "update.apk");
    }

    private void resolveOnUi(PluginCall call, JSObject data) {
        Activity activity = getActivity();
        if (activity == null) return;
        activity.runOnUiThread(() -> {
            if (data == null) call.resolve();
            else call.resolve(data);
        });
    }

    private void rejectOnUi(PluginCall call, String message) {
        Activity activity = getActivity();
        if (activity == null) return;
        activity.runOnUiThread(() -> call.reject(message));
    }

    @PluginMethod
    public void getInfo(PluginCall call) {
        try {
            PackageManager pm = getContext().getPackageManager();
            PackageInfo info = pm.getPackageInfo(getContext().getPackageName(), 0);
            long versionCode;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                versionCode = info.getLongVersionCode();
            } else {
                versionCode = info.versionCode;
            }
            JSObject ret = new JSObject();
            ret.put("versionCode", versionCode);
            ret.put("versionName", info.versionName == null ? "" : info.versionName);
            boolean canInstall = Build.VERSION.SDK_INT < Build.VERSION_CODES.O || pm.canRequestPackageInstalls();
            ret.put("canInstall", canInstall);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not read the app version.", e);
        }
    }

    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url");
        String expectedSha = call.getString("sha256", "");
        Long expectedSizeLong = call.getLong("size", -1L);
        long expectedSize = expectedSizeLong == null ? -1L : expectedSizeLong;
        if (url == null || url.trim().isEmpty()) {
            call.reject("Missing update URL.");
            return;
        }
        if (downloading) {
            call.reject("An update is already downloading.");
            return;
        }
        downloading = true;
        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                File dir = updateDir();
                if (!dir.exists() && !dir.mkdirs()) throw new Exception("Could not create the update folder.");
                File part = new File(dir, "update.apk.part");
                if (part.exists()) part.delete();

                URL updateUrl = new URL(url);
                conn = (HttpURLConnection) updateUrl.openConnection();
                conn.setInstanceFollowRedirects(true);
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(30000);
                conn.setRequestProperty("User-Agent", "PokemonCardsUpdater");
                conn.setRequestProperty("Accept", "application/vnd.android.package-archive, application/octet-stream, */*");
                int status = conn.getResponseCode();
                if (status != HttpURLConnection.HTTP_OK) {
                    throw new Exception("Update download failed (HTTP " + status + ").");
                }
                long total = conn.getContentLengthLong();
                if (total <= 0 && expectedSize > 0) total = expectedSize;

                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                long done = 0;
                int lastPercent = -1;
                try (
                    InputStream in = new BufferedInputStream(conn.getInputStream());
                    BufferedOutputStream out = new BufferedOutputStream(new FileOutputStream(part))
                ) {
                    byte[] buffer = new byte[65536];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        out.write(buffer, 0, read);
                        digest.update(buffer, 0, read);
                        done += read;
                        if (total > 0) {
                            int percent = (int) Math.min(100, (done * 100) / total);
                            if (percent != lastPercent) {
                                lastPercent = percent;
                                final int p = percent;
                                JSObject progress = new JSObject();
                                progress.put("percent", p);
                                Activity activity = getActivity();
                                if (activity != null) {
                                    activity.runOnUiThread(() -> notifyListeners("downloadProgress", progress));
                                }
                            }
                        }
                    }
                }

                if (expectedSize > 0 && part.length() != expectedSize) {
                    part.delete();
                    throw new Exception("The update file is incomplete. Please try again.");
                }
                if (expectedSha != null && !expectedSha.isEmpty()) {
                    String actual = bytesToHex(digest.digest());
                    if (!actual.equalsIgnoreCase(expectedSha.trim())) {
                        part.delete();
                        throw new Exception("The update file did not pass its safety check. Please try again.");
                    }
                }
                File out = apkFile();
                if (out.exists()) out.delete();
                if (!part.renameTo(out)) {
                    try (
                        InputStream in = new FileInputStream(part);
                        FileOutputStream fileOut = new FileOutputStream(out)
                    ) {
                        byte[] buffer = new byte[65536];
                        int read;
                        while ((read = in.read(buffer)) != -1) fileOut.write(buffer, 0, read);
                    }
                    part.delete();
                }
                JSObject ret = new JSObject();
                ret.put("size", out.length());
                ret.put("path", out.getAbsolutePath());
                resolveOnUi(call, ret);
            } catch (Exception e) {
                String msg = e.getMessage();
                if (msg == null || msg.isEmpty()) msg = "Could not download the update.";
                rejectOnUi(call, msg);
            } finally {
                if (conn != null) conn.disconnect();
                downloading = false;
            }
        });
    }

    private static String bytesToHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(String.format(Locale.US, "%02x", b));
        return sb.toString();
    }

    @PluginMethod
    public void install(PluginCall call) {
        File apk = apkFile();
        if (!apk.exists() || apk.length() < 100000) {
            call.reject("No update file yet. Download the update again.");
            return;
        }
        PackageManager pm = getContext().getPackageManager();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !pm.canRequestPackageInstalls()) {
            openInstallSettings();
            JSObject ret = new JSObject();
            ret.put("needsPermission", true);
            call.resolve(ret);
            return;
        }
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Could not open the installer.");
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                Uri apkUri = FileProvider.getUriForFile(
                    getContext(),
                    getContext().getPackageName() + ".fileprovider",
                    apk
                );
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(apkUri, "application/vnd.android.package-archive");
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                intent.setClipData(ClipData.newRawUri("update.apk", apkUri));
                List<ResolveInfo> handlers = pm.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY);
                for (ResolveInfo info : handlers) {
                    getContext().grantUriPermission(
                        info.activityInfo.packageName,
                        apkUri,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION
                    );
                }
                activity.startActivity(intent);
                JSObject ret = new JSObject();
                ret.put("started", true);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Could not open the installer. Please try again.", e);
            }
        });
    }

    @PluginMethod
    public void openInstallPermission(PluginCall call) {
        openInstallSettings();
        call.resolve();
    }

    private void openInstallSettings() {
        Activity activity = getActivity();
        if (activity == null) return;
        Intent intent;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
        } else {
            intent = new Intent(Settings.ACTION_SECURITY_SETTINGS);
        }
        activity.startActivity(intent);
    }
}
