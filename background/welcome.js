// Opens the welcome page once, right after SiteLore was installed. Updates open nothing.
browser.runtime.onInstalled?.addListener(({ reason, temporary }) => {
  if (reason === 'install' && !temporary) browser.tabs.create({ url: browser.runtime.getURL('welcome/welcome.html') }).catch(() => {});
});
