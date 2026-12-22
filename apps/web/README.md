# Voxora Web (`apps/web`)

Modern React + TypeScript + Tailwind CSS v4 frontend for Voxora. Connects seamlessly to both backends:
- **Part 1 (`apps/api`, port 4000)**: Auth, topics, room lifecycle, Redis matchmaking, and Socket.IO WebRTC signaling.
- **Part 2 (`apps/api-py`, port 8000)**: FastAPI AI reports, MCQs, revision notes, ELO/score analytics, and pipeline ops monitoring.

## Run Locally

```bash
cd apps/web
cp .env.example .env
npm install
npm run dev
```

Open http://localhost:5173. Seed accounts (`alice`, `bob`, `carol`, `dave`, `erin` at `voxora.test`, password `Test@1234`) have one-click quick-fill buttons on the login page.
