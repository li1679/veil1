## Design Context

### Users
- **Who**: Solo developer (project author), self-hosted open-source temporary email service
- **Context**: Personal tool for quick use — generating throwaway email addresses to grab verification codes, and programmatic access via API integration
- **Job to be done**: Get a working temp email address in < 3 seconds, see the verification code instantly, copy it, move on. Zero friction.

### Brand Personality
**Simple · Efficient · Clean**

- No marketing fluff, no decorative excess
- Tool-first: every pixel earns its place by serving a function
- Quiet confidence — the UI should feel like a well-made instrument, not a showpiece

### Design principles

- Cool white, graphite, silver and low-saturation ink tones. Express ink in tonal depth and negative space, never a painted landscape, scenery or calligraphy background. Use color sparingly for state and danger.
- Let layout, hierarchy, spacing and clear actions explain what to do. Remove redundant captions, slogans, instructional paragraphs and decorative badges. If essential context is needed, use an accessible info affordance. Retain form labels, accessible names and explicit consequences for destructive or irreversible actions.
- Use restrained Liquid Glass for controls, navigation and floating shells, not stacked blur or busy reading surfaces. Use system type, tabular digits, concentric radii, native switches and sheets. The design tokens live in `public/css/app/tokens.css`; keep them authoritative.
- Prioritize the first usable address, code and copy action. Give immediate feedback, never delay interaction for animation. Stop idle effects, respect reduced motion and transparency, and accommodate long addresses, keyboard users, light/dark/system modes and narrow screens.

### Technical constraints

- Static HTML, CSS, SVG and vanilla JavaScript ES modules under `public/`; no frontend build, runtime npm dependencies or external font/CDN requirement.
- Cloudflare Workers with D1, R2, Email Routing, scheduled cleanup and the existing security limiter. Wrangler compiles the Rust MIME core for wasm32-unknown-unknown.
- Fresh deployments only. Maintain D1 schema in `src/databaseSchema.js` and regenerate `d1-init.sql` from `initializationSql()` after schema changes.
