// Helper module to resolve absolute backend endpoints for web and native apps (Android/iOS)
// On native apps, relative URLs like "/api/..." fail because the local origin is "http://localhost", "capacitor://", or "file://"
// This resolver ensures we always route requests to the correct hosted Cloud Run server / custom domain.

export function getApiUrl(path: string): string {
  // Clean path format (ensure single leading slash)
  const cleanPath = path.startsWith('/') ? path : `/${path}`;

  // 1. Check if a dynamic localStorage override exists (very useful for live mobile app testing)
  if (typeof window !== "undefined") {
    const savedOverride = window.localStorage?.getItem("CUSTOM_BACKEND_URL");
    if (savedOverride) {
      const baseUrl = savedOverride.endsWith('/') ? savedOverride.slice(0, -1) : savedOverride;
      return `${baseUrl}${cleanPath}`;
    }
  }

  // 2. Check if an explicit backend URL environment override is defined (Vite env)
  const envBackendUrl = import.meta.env.VITE_BACKEND_URL;
  if (envBackendUrl) {
    const baseUrl = envBackendUrl.endsWith('/') ? envBackendUrl.slice(0, -1) : envBackendUrl;
    return `${baseUrl}${cleanPath}`;
  }

  // 3. Handle SSR / Server environments
  if (typeof window === "undefined") {
    return `http://localhost:3000${cleanPath}`;
  }

  const { hostname, origin, protocol, port } = window.location;

  // 4. Detect if running inside a native mobile app WebView (Capacitor, Cordova, or standard Android Webview)
  const isLocalStorageOrNativeFile = 
    protocol.startsWith('capacitor') || 
    protocol.startsWith('ionic') || 
    protocol.startsWith('file') || 
    protocol.startsWith('http-landing') ||
    (hostname === 'localhost' && port !== '3000' && port !== '5173');

  if (isLocalStorageOrNativeFile) {
    // Primary: Custom production domain (if full-stack node server is deployed there)
    // Secondary: The active Cloud Run container preview URL
    const PREFERRED_CUSTOM_DOMAIN = "https://digivasity.com";
    const CONTAINER_SHARED_URL = "https://ais-pre-3t4e3cwet4mpe2nggy3opj-33562663769.europe-west1.run.app";

    // Defaults to production custom domain, but falls back during testing to active preview container
    const activeBackend = PREFERRED_CUSTOM_DOMAIN || CONTAINER_SHARED_URL;
    
    console.log(`[API RESOLVER] Native app detected (${protocol}//${hostname}). Routing API to: ${activeBackend}${cleanPath}`);
    return `${activeBackend}${cleanPath}`;
  }

  // 5. Standard Browser Web flow: return path relative to current domain (automatic matching of whatever domain you are on)
  return `${origin}${cleanPath}`;
}
