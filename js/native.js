// Native Android helpers (Capacitor). On the website this file does nothing.
(function () {
  if (!isNativeApp()) return;
  document.documentElement.classList.add('native-app');

  // Take a photo (or pick one) with the phone's native camera dialog and
  // return it as a normal File, so the rest of the page works the same as on
  // the website.
  window.pickNativeImage = async function ({ cameraOnly = false } = {}) {
    const Cap = window.Capacitor;
    const Camera = Cap.Plugins && Cap.Plugins.Camera;
    if (!Camera) throw new Error('The camera plugin is not ready.');
    let media;
    if (cameraOnly && typeof Camera.takePhoto === 'function') {
      media = await Camera.takePhoto({
        quality: 92,
        correctOrientation: true,
        saveToGallery: false,
        editable: 'no',
      });
    } else if (!cameraOnly && typeof Camera.chooseFromGallery === 'function') {
      const picked = await Camera.chooseFromGallery({
        mediaType: 0, // photos
        allowMultipleSelection: false,
        quality: 92,
        correctOrientation: true,
        editable: 'no',
      });
      media = picked && picked.results && picked.results[0];
    } else {
      // Fallback for older plugin versions.
      const photo = await Camera.getPhoto({
        quality: 90,
        allowEditing: false,
        resultType: 'dataUrl',
        source: cameraOnly ? 'CAMERA' : 'PROMPT',
        correctOrientation: true,
        saveToGallery: false,
      });
      if (!photo || !photo.dataUrl) return null;
      const blob = await (await fetch(photo.dataUrl)).blob();
      return new File([blob], 'photo-' + Date.now() + '.jpg', { type: blob.type || 'image/jpeg' });
    }
    if (!media) return null;
    const src = media.webPath || (media.uri && typeof Cap.convertFileSrc === 'function' ? Cap.convertFileSrc(media.uri) : media.uri);
    if (!src) return null;
    const blob = await (await fetch(src)).blob();
    return new File([blob], 'photo-' + Date.now() + '.jpg', { type: blob.type || 'image/jpeg' });
  };

  // In-app update: read the installed version, download the new APK from the
  // repository, then open Android's installer.
  const Cap = window.Capacitor;
  const Updater = Cap && Cap.Plugins && Cap.Plugins.AppUpdater;
  window.PkcAppUpdater = {
    supported: !!Updater,
    async getInfo() {
      if (!Updater) throw new Error('App updates are only available in the Android app.');
      return await Updater.getInfo();
    },
    async checkForUpdate() {
      if (!Updater) throw new Error('App updates are only available in the Android app.');
      const info = await Updater.getInfo();
      const res = await fetch(rawGitHubUrl('apk/version.json') + '?v=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) throw new Error('Could not check for app updates (' + res.status + ').');
      const manifest = await res.json();
      const latestCode = Number(manifest.versionCode || 0);
      const apkPath = String(manifest.apkFile || 'apk/PokemonCardsScanner.apk').replace(/^\/+/, '');
      const apkUrl = /^https:\/\//i.test(apkPath)
        ? apkPath
        : rawGitHubUrl(apkPath) + '?v=' + encodeURIComponent(latestCode);
      return {
        versionCode: Number(info.versionCode || 0),
        versionName: info.versionName || '',
        latestVersionCode: latestCode,
        latestVersionName: manifest.versionName || '',
        available: latestCode > Number(info.versionCode || 0),
        apkUrl,
        sha256: manifest.sha256 || '',
        size: Number(manifest.size || 0),
        updatedAt: manifest.updatedAt || '',
      };
    },
    async download(update, onProgress) {
      if (!Updater) throw new Error('App updates are only available in the Android app.');
      let handle = null;
      try {
        if (typeof Updater.addListener === 'function') {
          handle = await Updater.addListener('downloadProgress', data => {
            onProgress?.(Math.max(0, Math.min(100, Number(data && data.percent) || 0)));
          });
        }
      } catch { /* progress is optional */ }
      try {
        return await Updater.download({
          url: update.apkUrl,
          sha256: update.sha256 || '',
          size: update.size || 0,
        });
      } finally {
        try { handle && await handle.remove(); } catch { /* ignore */ }
      }
    },
    async install() {
      if (!Updater) throw new Error('App updates are only available in the Android app.');
      return await Updater.install();
    },
    async openInstallPermission() {
      if (!Updater) return;
      try { await Updater.openInstallPermission(); } catch { /* ignore */ }
    },
  };
})();
