import type { AppUser } from "../modules/auth-context/app-users.repository.ts";

export type AppEnv = {
  Variables: {
    requestId: string;
    user: AppUser;
  };
};
