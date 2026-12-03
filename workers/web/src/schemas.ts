import { createBalanceSchemas } from "@bilan/shared/schemas";

import { BALANCE_PROVIDERS } from "./plugins";

export const { overviewResponseSchema } = createBalanceSchemas(BALANCE_PROVIDERS);
