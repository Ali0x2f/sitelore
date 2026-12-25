// Technologies whose logos are downloaded as one fixed set, the same for every user. Asking GitHub for a
// logo at the moment its technology is found would tell it what the site you are looking at is built with.
export const COMMON = [
  'WordPress|Drupal|Joomla|Ghost|Webflow|Wix|Squarespace|Contentful|Sanity|Strapi|Storyblok|Prismic|Craft CMS|TYPO3 CMS|Umbraco|Sitecore',
  'Adobe Experience Manager|HubSpot CMS Hub|Weebly|Framer Sites|Notion|Medium|Blogger|Tumblr|Discourse|phpBB|MediaWiki|Elementor|Divi|Yoast SEO',
  'RankMath SEO|WP Rocket|Contact Form 7|Jetpack|Shopify|WooCommerce|Magento|PrestaShop|BigCommerce|OpenCart|Salesforce Commerce Cloud|SAP Commerce Cloud',
  'Cart Functionality|Klaviyo|Trustpilot|React|Vue.js|Angular|AngularJS|Svelte|SvelteKit|Next.js|Nuxt.js|Remix|Astro|Gatsby|Preact|Ember.js|Backbone.js',
  'Alpine.js|SolidJS|Qwik|Stimulus|Turbo|Livewire|Inertia.js|Redux|MobX|RxJS|GSAP|Three.js|D3|Chart.js|Hugo|Jekyll|Eleventy|Hexo|Docusaurus|VitePress',
  'VuePress|Gridsome|jQuery|jQuery UI|jQuery Migrate|Lodash|Underscore.js|Moment.js|Day.js|Axios|core-js|Modernizr|Polyfill|Swiper|Slick|Lightbox',
  'FancyBox|Select2|Lozad.js|LazySizes|Hammer.js|Popper|Prism|Highlight.js|Leaflet|Mapbox GL JS|OpenLayers|Google Maps|Socket.io|Apollo|GraphQL',
  'styled-components|Emotion|Vite|Babel|TypeScript|Module Federation|PWA|Open Graph|Priority Hints|Bootstrap|Tailwind CSS|Bulma|Material Design Lite|MUI',
  'Ant Design|Chakra UI|Radix UI|shadcn/ui|UIKit|Semantic UI|Animate.css|Font Awesome|Google Font API|Adobe Fonts|Typekit|PHP|Python|Ruby|Java|Node.js|Go',
  'Perl|Lua|Erlang|Elixir|Scala|Rust|Laravel|Symfony|CodeIgniter|CakePHP|Yii|Django|Flask|FastAPI|Ruby on Rails|Express|Koa|Spring|Microsoft ASP.NET',
  'Blazor|Phoenix Framework|Adobe ColdFusion|MySQL|MariaDB|PostgreSQL|MongoDB|Redis|SQLite|Firebase|Supabase|Elasticsearch|Algolia|Nginx',
  'Apache HTTP Server|LiteSpeed|IIS|Caddy|Apache Tomcat|Jetty|Envoy|Varnish|Kong|Phusion Passenger|Ubuntu|Debian|CentOS|Windows Server|Docker|Cloudflare',
  'Cloudflare Bot Management|Cloudflare Browser Insights|Cloudflare Turnstile|Akamai|Akamai Bot Manager|Amazon CloudFront|Amazon Web Services|Amazon S3',
  'Amazon ALB|Amazon ELB|Amazon EC2|jsDelivr|cdnjs|Unpkg|Google Cloud|Google Cloud CDN|Google Cloud Storage|Google Hosted Libraries|Azure|Azure CDN',
  'Azure Front Door|Vercel|Netlify|Heroku|GitHub Pages|Render|Fly.io|WP Engine|Kinsta|Pantheon|Acquia Cloud Platform|Sucuri|Imperva|KeyCDN|Bunny',
  'Google Analytics|Google Tag Manager|Google Ads|Google AdSense|Google Publisher Tag|Google Sign-in|Google Optimize|Google Workspace|Facebook Pixel',
  'Facebook Login|Hotjar|Microsoft Clarity|Matomo Analytics|Plausible|Fathom|Umami|Mixpanel|Amplitude|Segment|Heap|PostHog|FullStory|Adobe Analytics',
  'Adobe Target|Tealium|New Relic|Datadog|Sentry|Dynatrace|LogRocket|Optimizely|VWO|LaunchDarkly|TikTok Pixel|Linkedin Insight Tag',
  'Pinterest Conversion Tag|Twitter Ads|Microsoft Advertising|Criteo|Taboola|Outbrain|DoubleClick Floodlight|Amazon Advertising|Prebid|comScore',
  'Quantcast Measure|Snap Pixel|OneTrust|Cookiebot|Osano|TrustArc|Didomi|Quantcast Choice|CookieYes|Usercentrics|HTTP/2|HTTP/3|reCAPTCHA|hCaptcha|Auth0',
  'Okta|Clerk|DataDome|PerimeterX|Let\'s Encrypt|Stripe|PayPal|Apple Pay|Google Pay|Shop Pay|Klarna Checkout|Afterpay|Affirm|Adyen|Braintree|Square',
  'Amazon Pay|Visa|Mastercard|American Express|Venmo|HubSpot|HubSpot Analytics|HubSpot Chat|Salesforce|Marketo|Intercom|Zendesk|Zendesk Chat|Drift',
  'Tawk.to|LiveChat|Tidio|Freshchat|OneSignal|Braze|Typeform|Calendly|YouTube|Vimeo|Wistia|Disqus|AddThis|Cloudinary|LottieFiles|Swagger UI|Storybook',
].join('|').split('|');

/** Logo file names come from the downloaded rules: only plain SVG and PNG names are accepted. */
export const isLogoFile = (f) => typeof f === 'string' && /^[^/\\]+\.(svg|png)$/i.test(f);
