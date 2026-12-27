import { z } from "zod";

// Configure this before constructing any schemas. Our script policy disallows
// generated JavaScript. Skip Zod's caught Function() probe and use its regular
// parser directly, so real startup errors stand out in browser diagnostics.
z.config({ jitless: true });
