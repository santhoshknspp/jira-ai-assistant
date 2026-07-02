/** Hard limits — never exceed these regardless of .env */
export const API_LIMITS = {
  MAX_PER_REQUEST: 50,
  MAX_TOTAL_FETCH: 100,
  MAX_BATCH_CALLS: 2,
} as const;
