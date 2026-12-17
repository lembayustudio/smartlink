(() => {
  const link = document.querySelector('main a.action-primary');
  const href = link?.getAttribute('href');
  // Only accept the absolute URL shape generated for the native WhatsApp link.
  if (!href || !/^https:\/\/wa\.me\/[1-9][0-9]{1,14}\?text=(?:[A-Za-z0-9_.!~*'()-]|%[0-9A-F]{2})+$/.test(href)) return;

  try {
    window.location.replace(href);
  } catch {
    // Navigation may be blocked. Leave both native links available.
  }
})();
