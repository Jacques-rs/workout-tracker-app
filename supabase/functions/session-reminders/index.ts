import { createSender } from "./sender.mjs";

Deno.serve(createSender({ env: Deno.env.toObject(), fetch }));
