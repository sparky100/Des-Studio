# simmodlr — CLAUDE.md

This project uses **OpenCode**, not Claude Code. See the following files for authoritative guidance:

| File | Purpose |
|---|---|
| `AGENTS.md` | Architectural contract, tech stack, coding conventions, testing rules |
| `opencode.json` | Agent profiles, routing logic, permissions, MCP servers |
| `.opencode/skills/` | Reusable skill workflows (run-tests, commit-push, build-verify) |
| `docs/addition1_entity_model.md` | Entity model, action vocabulary, distribution specs |
| `docs/Flow_User_Guide.md` | End-user guide for modellers |
| `docs/Flow_Product_Spec.md` | Product specification |
| `docs/Flow_Engineering_Spec.md` | Engineering specification |
| `docs/Flow_Specification.md` | Documentation index and reading guide |
| `docs/Flow_RealTime_Integration_Guide.md` | Real-time data adapter integration guide |
| `reference-models/README.md` | Opt-in reference models and `npm run test:reference` (not part of `npm test` or push/PR CI) |
| `docs/decisions/ADR-020-draw-run-live-preview.md` | Draw/Run integration — explored (Phase 1 live preview shipped, dogfooded, removed), then decided against: the Draw and Run canvases remain separate surfaces |

## Schema Contract

Any change that adds a field to model_json, db/models.js serialisation, or the Supabase schema must include a corresponding Vitest round-trip assertion in tests/db/. PRs without this are incomplete.
