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
})();
