# Bo Wu — Portfolio & Engineering Showcase

[![Live Site](https://img.shields.io/badge/Live-brob.uk-ea580c?style=flat&logo=cloudflare)](https://brob.uk)
[![Astro](https://img.shields.io/badge/Astro-7.4-bc52ee?logo=astro)](https://astro.build)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-f38020?logo=cloudflare)](https://developers.cloudflare.com/workers/)
[![Three.js](https://img.shields.io/badge/Three.js-WebGL-000000?logo=three.js)](https://threejs.org/)

Personal portfolio for **Bo Wu**, Hardware Engineer specializing in silicon testing, Automated Test Equipment (ATE), and embedded Linux.

**Live site:** [https://brob.uk](https://brob.uk)

---

## Features

- **3D Models:** Interactive WebGL CAD viewer rendering authentic B-Rep geometry tessellated directly from CAD STEP models using Open CASCADE, plus client-side STEP/IGES/STL/OBJ/3MF/GLB upload.
- **Playkeys for Plex Web:** Manifest V3 browser extension for global media keys, playback status badges, and self-hosted Plex servers.
- **WristTunes:** Standalone Wear OS 3+ music client and offline sync player compatible with Plex Media Server.
- **Interactive Test Suites (`#lab`):** Network Anycast benchmark, Display motion blur & fullscreen panel tests, Audio DAC & 20 Hz–20 kHz analyzer, WebCodecs hardware/software video studio, Mouse polling oscilloscope & Optical Loop Latency benchmark, and 104-key NKRO switch matrix.
- **brobOS Console (`` ` `` / `~` or Header Terminal):** Virtual repository filesystem browser (`ls`, `cat`, `grep`, `tree`), JSON diagnostics export (`diag`), and interactive ATE/VLSI Easter eggs.
- **Debug:** Client-side telemetry dashboard displaying local GPU, CPU, RAM, display scaling, media codecs, and Cloudflare edge data with zero telemetry persistence.

---

## Tech Stack

- **Framework:** [Astro 7](https://astro.build) (Static + Edge APIs on Cloudflare Workers & D1)
- **3D Graphics:** [Three.js](https://threejs.org) with OrbitControls
- **CAD Kernel:** [Open CASCADE Technology](https://dev.opencascade.org/) (`occt-import-js`)
- **Theme:** Modern engineering dark/light palette with CSS custom properties

---

## Development

```bash
# Install dependencies
npm install

# Start local development server
npm run dev

# Run unit tests & full verification (tests, build, tsc, wrangler dry-run)
npm test
npm run check

# Build & deploy to Cloudflare Workers
npm run deploy
```


---

## 🤖 AI Agent & Developer Guidelines

Operational rulebooks, architectural constraints, and sensitive project specifications for AI pair programmers (e.g. Antigravity) are maintained in the private vault:
👉 **[`bowuu/agent-rules`](https://github.com/bowuu/agent-rules)** (`repos/portfolio/AGENTS.md`)

To sync local guidelines across devices, clone the private vault alongside this project and run:
```powershell
cd agent-rules
.\sync.ps1 -Action deploy
```

---

## 📜 License

- **Website Source Code:** Licensed under the [MIT License](LICENSE).
- **Personal Content & 3D CAD Models:** All rights reserved. Personal likeness, resume data, and 3D CAD models in `/public/models/` may not be reproduced or used to misrepresent personal identity.
