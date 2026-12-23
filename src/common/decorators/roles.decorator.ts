import { SetMetadata } from '@nestjs/common';
import { Role } from '@prisma/client';

export const ROLES_KEY = 'roles';

/** Restricts a route to the listed user roles (least privilege). */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
