// What the public site says about itself. Page metadata, the sitemap, robots.txt, the social
// card and the structured data all read from here, so they cannot drift apart.

/**
 * The name, spelled one way everywhere it is written: titles, descriptions, structured data and the
 * pages themselves. Search engines do not treat a Greek Λ as an A, so a second spelling splits what
 * they know about the site in two.
 */
export const SITE_NAME = "DLWAY";
export const SITE_TAGLINE = "Deep Learning, Your Way";

export const SITE_TITLE = `${SITE_NAME}: ${SITE_TAGLINE} | ML Workspace in Your Browser`;
export const SITE_DESCRIPTION =
  "DLWAY is a zero-install ML workspace in your browser: prepare data, design neural networks visually, train on your own GPU, and keep your data on your device.";

export const SITE_KEYWORDS = [
  "DLWAY",
  "machine learning in the browser",
  "browser-based ML IDE",
  "visual neural network builder",
  "no-code deep learning",
  "TensorFlow.js training",
  "WebGPU machine learning",
  "Python in the browser",
  "Pyodide",
  "DuckDB-WASM",
  "data preparation tool",
  "ML pipelines",
  "local-first data science",
  "private machine learning",
];

/** The card shown when a link to the site is shared (app/opengraph-image.tsx draws it). */
export const SOCIAL_IMAGE = {
  url: "/opengraph-image",
  width: 1200,
  height: 630,
  alt: `${SITE_NAME}: ${SITE_TAGLINE}. A machine learning workspace that runs in your browser.`,
};

/**
 * DLWAY's own profiles on other sites. The footer and the contact page link to them, and the structured
 * data lists them as `sameAs`, which is how a search engine learns that those pages and this site are one
 * organisation. Only a profile that exists belongs here: a link to a site's front page says nothing about
 * DLWAY. Use the public address of a page, never its admin view (which visitors cannot open).
 */
export interface SocialProfile {
  label: "GitHub" | "LinkedIn" | "X" | "Instagram" | "YouTube";
  href: string;
}
export const SOCIAL_PROFILES: SocialProfile[] = [
  { label: "X", href: "https://x.com/dlwayorg" },
  { label: "LinkedIn", href: "https://www.linkedin.com/company/145281867/" },
  // Not yet: uncomment with the real address once each profile exists.
  // { label: "Instagram", href: "https://www.instagram.com/<handle>/" },
  // { label: "YouTube", href: "https://www.youtube.com/@<handle>" },
];

/** The public contact address: the contact page, the privacy page, the structured data and the contact form's inbox. */
export const CONTACT_EMAIL = "info@dlway.org";
/** Where bug reports and suggestions from the feedback page are sent. */
export const SUPPORT_EMAIL = "support@dlway.org";

/** Where the site lives. A production build that was never told its address still points search engines here, not at localhost. */
export const PRODUCTION_ORIGIN = "https://dlway.org";

/** The site's origin without a trailing slash. Set NEXT_PUBLIC_APP_URL (already used for sign-in redirects) in each environment. */
export function siteUrl(env: Record<string, string | undefined> = process.env): string {
  const configured =
    env.NEXT_PUBLIC_APP_URL ||
    (env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : "") ||
    (env.NODE_ENV === "production" ? PRODUCTION_ORIGIN : "http://localhost:3000");
  return configured.replace(/\/+$/, "");
}

export function absoluteUrl(path = "/"): string {
  return `${siteUrl()}${path.startsWith("/") ? path : `/${path}`}`;
}

/** The public pages, for the sitemap and the footer. Studio and the sign-in pages are private and left out. */
export const PUBLIC_PAGES: { path: string; label: string; priority: number; changeFrequency: "daily" | "weekly" | "monthly" | "yearly" }[] = [
  { path: "/", label: "Home", priority: 1, changeFrequency: "weekly" },
  { path: "/download", label: "Download DLWAY Desktop", priority: 0.9, changeFrequency: "weekly" },
  { path: "/docs", label: "Documentation", priority: 0.9, changeFrequency: "weekly" },
  { path: "/tutorials", label: "Tutorials", priority: 0.8, changeFrequency: "weekly" },
  // { path: "/pricing", label: "Pricing", priority: 0.8, changeFrequency: "monthly" }, // Pricing is switched off for now.
  { path: "/about", label: "About", priority: 0.6, changeFrequency: "monthly" },
  { path: "/blog", label: "Blog", priority: 0.5, changeFrequency: "weekly" },
  { path: "/contact", label: "Contact", priority: 0.4, changeFrequency: "yearly" },
  { path: "/feedback", label: "Report a bug or suggest an idea", priority: 0.3, changeFrequency: "yearly" },
  { path: "/privacy", label: "Privacy", priority: 0.3, changeFrequency: "yearly" },
];
