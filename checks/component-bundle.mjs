import { fileURLToPath } from "node:url";

process.env.RAYON_NUM_THREADS ??= "2";
const { rolldown } =
  await import("../frontend/node_modules/rolldown/dist/index.mjs");
export async function componentBundle(source) {
  const frontend = fileURLToPath(new URL("../frontend/", import.meta.url));
  // A virtual entry keeps generated JavaScript out of the frontend checkout.
  const entry = frontend + "component-smoke-entry.js";
  const bundle = await rolldown({
    cwd: frontend,
    input: entry,
    platform: "browser",
    tsconfig: frontend + "tsconfig.json",
    preserveEntrySignatures: "strict",
    transform: {
      define: {
        __DEV__: "false",
        __DEMO__: "false",
        __HASS_URL__: '""',
        __STATIC_PATH__: '"/static/"',
      },
    },
    plugins: [
      {
        name: "component-smoke-entry",
        resolveId: (id) => (id === entry ? id : null),
        load: (id) => (id === entry ? source : null),
      },
    ],
  });

  try {
    const { output } = await bundle.generate({
      format: "es",
      codeSplitting: false,
    });
    return output[0].code;
  } finally {
    await bundle.close();
  }
}
