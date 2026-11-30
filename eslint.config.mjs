import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig([
  // The build output is checked through its source in src/.
  globalIgnores(["dist/"]),
  js.configs.recommended,
  tseslint.configs.recommended,
]);
