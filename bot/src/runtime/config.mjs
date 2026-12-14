import { createRedactionKernel } from '../../../capabilities/shared/redaction.mjs';

export function createRedactor(config = {}) {
  return createRedactionKernel(config);
}
