import { createParamDecorator, ExecutionContext } from '@nestjs/common';

/** Device identity set by DeviceKeyGuard after the API key was verified. */
export interface AuthDevice {
  id: string;
  deviceUid: string;
  keyId: string;
}

export const CurrentDevice = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthDevice => ctx.switchToHttp().getRequest<{ device: AuthDevice }>().device,
);
