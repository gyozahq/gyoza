# Gyoza screens

React, TypeScript, Vite, Tailwind and shadcn/ui on Base UI. `src/components/ui` comes from shadcn (`npx shadcn add NAME`); Gyoza's own screens are in `src/app`, and `src/lib/gyoza.ts` is the only file that talks to the engine.

```bash
npm install
npm run build     # then `gyoza web` serves these screens
```

## Rules for a screen

- Use the parts in `src/components/ui` and add missing ones with shadcn. Do not hand-write a menu, dialog, switch or tab.
- Use `Page`, `Section` and `Rows` from `src/app/page.tsx`, so every page has one column, one title size and one kind of list.
- Colours come from the theme tokens in `src/index.css`: `live` for running, `wait` for what needs a person, `good` for done. Everything else stays neutral.
- Say what a person can do in plain words. No names of internals, no ids, no raw errors where a sentence will do.
- Every list has a loading state (`Skeleton`), an empty state (`Empty`) that says what to do next, and a visible error.
- One main button per section. Anything that deletes asks first.
- Never show made-up data. If the engine does not have it, leave it out.
