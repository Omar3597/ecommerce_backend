import { cacheAdapter } from "../../infra/cache";
import { ActionTokenType } from "./types/action-token-type.enum";
import type { IActionTokenPayload } from "./types/action-token-payload.interface";

// TTL in seconds — 10 minutes
const ACTION_TOKEN_TTL_SECONDS = 10 * 60;

export interface IOtpData {
  hashedOtp: string;
  attempts: number;
  payload: IActionTokenPayload;
}

export class TokenRepo {
  setOtp(
    identifier: string,
    type: ActionTokenType,
    hashedOtp: string,
    payload: IActionTokenPayload,
  ): Promise<void> {
    const key = this.buildKey(identifier, type);
    const otpData: IOtpData = {
      hashedOtp,
      attempts: 0,
      payload,
    };
    return cacheAdapter.set<IOtpData>(
      key,
      otpData,
      ACTION_TOKEN_TTL_SECONDS,
    );
  }

  getOtp(identifier: string, type: ActionTokenType): Promise<IOtpData | null> {
    const key = this.buildKey(identifier, type);
    return cacheAdapter.get<IOtpData>(key);
  }

  incrementAttempts(identifier: string, type: ActionTokenType, updatedData: IOtpData): Promise<void> {
    const key = this.buildKey(identifier, type);
    // Replace with new attempts count, resetting TTL to full window is usually fine for OTP. 
    // If strict exact TTL needed, integration with redis 'KEEPTTL' equivalent should be done in cacheAdapter.
    return cacheAdapter.set<IOtpData>(key, updatedData, ACTION_TOKEN_TTL_SECONDS);
  }

  deleteOtp(identifier: string, type: ActionTokenType): Promise<void> {
    const key = this.buildKey(identifier, type);
    return cacheAdapter.del(key);
  }

  private buildKey(identifier: string, type: ActionTokenType): string {
    return `otp_data:${type}:${identifier}`;
  }
}
