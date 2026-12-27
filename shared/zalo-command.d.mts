export function zaloSetupCommand(input: string): boolean;
export function zaloOrdersCommand(input: string): boolean;
export function slipRequest(input:string): {order:string;role:"customer"|"kitchen"|"driver"} | undefined;
export function zaloFinanceCommand(input: string, now?: number): { period: string; format?: string } | undefined;
export function zaloReportCommand(input: string): string | undefined;
