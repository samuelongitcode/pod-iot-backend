import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';

/** Skips the user JWT check (health, login, device-authenticated routes). */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
