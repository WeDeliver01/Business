import next from "eslint-config-next";

export default [...next, { ignores: [".next/", "src/lib/api/schema.d.ts", "playwright-report/"] }];
