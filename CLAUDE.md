# PowerWasher

A 3D power washing game built with Three.js.

## Architecture

- `index.html` — entry point
- `src/main.js` — scene setup, game loop
- `src/` — game modules (washer, dirt, physics, ui, etc.)
- `assets/` — textures, models, audio

## Stack

- Three.js for 3D rendering
- Vite for dev/build

## Dev

```bash
npm install
npm run dev
```

## Agent Roles

- **Planner**: Fable 5 (`claude-fable-5`) — game design, architecture decisions, task breakdown
- **Executor**: Sonnet 4.6 (`claude-sonnet-4-6`) — implementation, coding, debugging
