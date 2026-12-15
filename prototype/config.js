// Backend API URL config.
// On Vercel or local backend server.ps1, "" uses same-origin "/api/ai".
// On GitHub Pages, automatically routes AI calls to the Vercel Groq backend.
window.BHARATTRIP_API_URL =
  (typeof location !== "undefined" && location.hostname.endsWith("github.io"))
    ? "https://bharattrip-ai-operations.vercel.app/api/ai"
    : "";
