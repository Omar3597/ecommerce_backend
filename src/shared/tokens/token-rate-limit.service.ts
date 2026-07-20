import { cacheAdapter } from "../../infra/cache";
import { ActionTokenType } from "./types/action-token-type.enum";
import AppError from "../errors/appError";

const HOURLY_CAPS: Record<ActionTokenType, number> = {
  [ActionTokenType.VERIFICATION]: 5,
  [ActionTokenType.PASSWORD_RESET]: 4,
  [ActionTokenType.EMAIL_CHANGE]: 2,
};

export class TokenRateLimitService {
  async checkAndRecordRequest(identifier: string, type: ActionTokenType): Promise<void> {
    const cooldownKey = `otp_cooldown:${type}:${identifier}`;
    const hourlyKey = `otp_hourly:${type}:${identifier}`;
    
    // 1. Check strict 60s cooldown
    const isOnCooldown = await cacheAdapter.get(cooldownKey);
    if (isOnCooldown) {
      throw new AppError(429, "Please wait 60 seconds before requesting another code.");
    }
    
    // 2. Check Hourly Caps
    const maxHourlyRequests = HOURLY_CAPS[type];
    const currentHourlyRequests = await cacheAdapter.get<number>(hourlyKey) || 0;
    
    if (currentHourlyRequests >= maxHourlyRequests) {
      throw new AppError(429, `Too many requests for this action. Please try again later.`);
    }
    
    // 3. Record the new request
    await cacheAdapter.set(cooldownKey, true, 60);

    if (currentHourlyRequests === 0) {
        // Start a new 1-hour window
        await cacheAdapter.set(hourlyKey, 1, 60 * 60);
    } else {
        // Increment the window.
        // *Note for production*: If `cacheAdapter.set` overwrites TTL, 
        // you would want to use a raw Redis INCR command here to keep the original 1-hour rolling window alive.
        await cacheAdapter.set(hourlyKey, currentHourlyRequests + 1, 60 * 60); 
    }
  }
}
