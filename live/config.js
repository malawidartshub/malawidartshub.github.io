// MDH Live — owner configuration. Only the owner edits this file (it ships with the app).
window.MDH_CONFIG = {
  appName: "MDH Live",
  // Logo burned into every stream & recording, top-right corner. Cannot be turned off in the app.
  logo: "logo.png",
  // Owner device log + remote control (Supabase). Leave blank to run without the log.
  supabaseUrl: "https://ejimhaitetmmxuoucnao.supabase.co",
  supabaseAnonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVqaW1oYWl0ZXRtbXh1b3VjbmFvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY3NjE3NDUsImV4cCI6MjExMjMzNzc0NX0.-4tACJowjVyqwBfo5qGlfpNxq1YMQXoNh1SBixrHAu4",
  // "Connect with Facebook" (Android app): Meta app ID + Graph API version
  fbAppId: "2408591259677795",
  fbConfigId: "1718442279801735",
  fbGraph: "v25.0",
  // Optional extra TURN servers for phones on mobile data (PeerJS already includes public ones).
  extraIce: [
    { urls: "stun:stun.relay.metered.ca:80" },
    { urls: ["turn:global.relay.metered.ca:80", "turn:global.relay.metered.ca:80?transport=tcp", "turn:global.relay.metered.ca:443", "turns:global.relay.metered.ca:443?transport=tcp"],
      username: "1bc3ec3ef3a26291a06d624d", credential: "GlN44Zm1tU0vaH97" }
  ]
};
