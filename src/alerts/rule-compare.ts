import { ComparisonOperator } from '@prisma/client';

export function isBreached(value: number, operator: ComparisonOperator, threshold: number): boolean {
  switch (operator) {
    case 'GT':
      return value > threshold;
    case 'GTE':
      return value >= threshold;
    case 'LT':
      return value < threshold;
    case 'LTE':
      return value <= threshold;
  }
}

export const OPERATOR_SYMBOL: Record<ComparisonOperator, string> = { GT: '>', GTE: '>=', LT: '<', LTE: '<=' };
