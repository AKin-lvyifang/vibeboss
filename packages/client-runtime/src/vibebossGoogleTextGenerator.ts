/** Gemini API (AI Studio keys). */
export const GOOGLE_GEMINI_API_URL = "https://generativelanguage.googleapis.com/v1beta";
const GOOGLE_AGENT_PLATFORM_HOST = "aiplatform.googleapis.com";

/** How a Google text generator is reached; the choice lives in its base URL. */
export interface GoogleAccess {
  readonly api: "gemini" | "agentPlatform";
  /** Agent Platform only. Empty for an express key, which needs no project. */
  readonly project: string;
  /** Agent Platform only, used with a project. */
  readonly region: string;
}

export const DEFAULT_GOOGLE_ACCESS: GoogleAccess = { api: "gemini", project: "", region: "global" };

/** The base URL for Google's choices; the server tells the two APIs apart by its host. */
export function googleBaseUrl(access: GoogleAccess): string {
  if (access.api === "gemini") return GOOGLE_GEMINI_API_URL;
  const project = access.project.trim();
  if (!project) return `https://${GOOGLE_AGENT_PLATFORM_HOST}/v1`;
  const region = access.region.trim() || "global";
  const host =
    region === "global" ? GOOGLE_AGENT_PLATFORM_HOST : `${region}-${GOOGLE_AGENT_PLATFORM_HOST}`;
  return `https://${host}/v1/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(region)}`;
}

/** Reads the choices back from a saved base URL; anything else is kept as a Gemini API URL. */
export function parseGoogleBaseUrl(baseUrl: string): GoogleAccess {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return DEFAULT_GOOGLE_ACCESS;
  }
  if (!url.hostname.endsWith(GOOGLE_AGENT_PLATFORM_HOST)) return DEFAULT_GOOGLE_ACCESS;
  const match = /\/projects\/([^/]+)\/locations\/([^/]+)/.exec(url.pathname);
  return match
    ? {
        api: "agentPlatform",
        project: decodeURIComponent(match[1]!),
        region: decodeURIComponent(match[2]!),
      }
    : { api: "agentPlatform", project: "", region: "global" };
}
