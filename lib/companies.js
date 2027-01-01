// Companies people are likely to meet, by registrable domain.
export const COMPANIES = {
  'google-analytics.com': ['Google Analytics', 'measures visits'], 'googletagmanager.com': ['Google Tag Manager', 'loads other trackers'],
  'doubleclick.net': ['Google Ads', 'advertising'], 'googlesyndication.com': ['Google Ads', 'advertising'], 'googleadservices.com': ['Google Ads', 'advertising'],
  'gstatic.com': ['Google', 'shared files and fonts'], 'googleapis.com': ['Google', 'shared services'], 'google.com': ['Google', ''],
  'facebook.net': ['Meta (Facebook)', 'advertising'], 'facebook.com': ['Meta (Facebook)', 'advertising'],
  'hotjar.com': ['Hotjar', 'records visits'], 'hotjar.io': ['Hotjar', 'records visits'], 'fullstory.com': ['FullStory', 'records visits'], 'clarity.ms': ['Microsoft Clarity', 'records visits'], 'mouseflow.com': ['Mouseflow', 'records visits'], 'smartlook.com': ['Smartlook', 'records visits'],
  'segment.io': ['Segment', 'passes your activity to other tools'], 'segment.com': ['Segment', 'passes your activity to other tools'], 'mixpanel.com': ['Mixpanel', 'measures behaviour'], 'amplitude.com': ['Amplitude', 'measures behaviour'],
  'sentry.io': ['Sentry', 'error reports'], 'nr-data.net': ['New Relic', 'performance'], 'newrelic.com': ['New Relic', 'performance'], 'datadoghq.com': ['Datadog', 'performance'],
  'tiktok.com': ['TikTok', 'advertising'], 'linkedin.com': ['LinkedIn', 'advertising'], 'bing.com': ['Microsoft Ads', 'advertising'], 'criteo.com': ['Criteo', 'advertising'], 'taboola.com': ['Taboola', 'advertising'], 'outbrain.com': ['Outbrain', 'advertising'], 'adnxs.com': ['Xandr', 'advertising'],
  'algolia.net': ['Algolia', 'search'], 'algolianet.com': ['Algolia', 'search'], 'algolia.com': ['Algolia', 'search'], 'algolia.io': ['Algolia', 'search'],
  'stripe.com': ['Stripe', 'payments'], 'paypal.com': ['PayPal', 'payments'], 'intercom.io': ['Intercom', 'support chat'], 'hubspot.com': ['HubSpot', 'marketing'],
  'cloudflare.com': ['Cloudflare', 'delivery and protection'], 'cloudflareinsights.com': ['Cloudflare', 'measures visits'], 'jsdelivr.net': ['jsDelivr', 'shared files'], 'unpkg.com': ['unpkg', 'shared files'], 'cloudfront.net': ['Amazon CloudFront', 'delivery'], 'amazonaws.com': ['Amazon Web Services', 'hosting'],
  'youtube.com': ['YouTube', 'video'], 'vimeo.com': ['Vimeo', 'video'],
  'snapchat.com': ['Snapchat', 'advertising'], 'quantserve.com': ['Quantcast', 'advertising'], 'scorecardresearch.com': ['Comscore', 'measures visits'], 'plausible.io': ['Plausible', 'measures visits'], 'matomo.cloud': ['Matomo', 'measures visits'],
  'appsflyer.com': ['AppsFlyer', 'measures ad clicks'], 'adjust.com': ['Adjust', 'measures ad clicks'], 'branch.io': ['Branch', 'links to apps'], 'optimizely.com': ['Optimizely', 'tests page variants'], 'launchdarkly.com': ['LaunchDarkly', 'switches features on and off'],
};

/** Purposes that mean "learns about your visit". */
export const TRACKING_PURPOSE = /advert|records|activity|measures|trackers/;
