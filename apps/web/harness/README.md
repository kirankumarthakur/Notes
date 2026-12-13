# Harness pages

Each directory here is a small page that mounts one engine on its own — the ink engine, the text
editor — without the app around it. They exist so those engines can be driven in a real browser
by `e2e/*-harness.spec.ts`, with trusted pen and touch input, independently of the app's UI.

The dev server serves them at `/harness/<name>/`; the production build does not include them.
