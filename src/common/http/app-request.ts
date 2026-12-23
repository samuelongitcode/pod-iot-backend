import type { Request } from 'express';
import type { AuthDevice } from '../decorators/current-device.decorator';
import type { AuthUser } from '../decorators/current-user.decorator';

/** Express request with the identities set by the auth guards. */
export interface AppRequest extends Request {
  user?: AuthUser;
  device?: AuthDevice;
}
