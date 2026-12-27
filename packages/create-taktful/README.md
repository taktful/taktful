# create-taktful

Makes a new [taktful](https://www.npmjs.com/package/taktful) project: one OGraf graphic, a text box that slides in, with a dev server, a build and Playwright tests.

## Use

It needs Node 24. The folder must be empty or not exist.

```sh
npm create taktful my-graphics
cd my-graphics
npm install
npx playwright install chromium
npm run dev
```

pnpm, Yarn and Bun work too (`pnpm create taktful`).

## Docs

- [Your first graphic](https://taktful.github.io/taktful/#/first-graphic) walks through the project's files.
