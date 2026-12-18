// Quadton Browser branding preferences.
// The updater and maintenance service are disabled in the Milestone 1 build,
// so these URLs are informational only.

pref("startup.homepage_override_url", "");
pref("startup.homepage_welcome_url", "");
pref("startup.homepage_welcome_url.additional", "");

// Disable the default browser first-run prompt from Firefox's default profile.
pref("browser.shell.checkDefaultBrowser", false);

// No Firefox update checks: this is a manually updated alpha.
pref("app.update.interval", 86400);
pref("app.update.url.manual", "https://github.com/quadton/quadton-browser/releases");
pref("app.update.url.details", "https://github.com/quadton/quadton-browser/releases");
pref("app.releaseNotesURL", "https://github.com/quadton/quadton-browser/releases");
pref("app.releaseNotesURL.aboutDialog", "about:blank");
pref("app.releaseNotesURL.prompt", "https://github.com/quadton/quadton-browser/releases");
pref("app.update.badgeWaitTime", 345600);

// Keep few lines of headroom for the devtools self-XSS warning.
pref("devtools.selfxss.count", 0);
