
import { SecurityUtils } from "../utils/security.utils";
import { TokenRepo } from "./token.repo";
import { ActionTokenType } from "./types/action-token-type.enum";
import type { IActionTokenPayload } from "./types/action-token-payload.interface";
import AppError from "../errors/appError";
import { TokenRateLimitService } from "./token-rate-limit.service";



export class TokenService {
  private readonly securityUtils = new SecurityUtils();
  private readonly tokenRepo = new TokenRepo();
  private readonly rateLimitService = new TokenRateLimitService();

  async generateActionOTP(
    identifier: string,
    payload: IActionTokenPayload,
    type: ActionTokenType,
  ): Promise<string> {
    const hashedIdentifier = this.securityUtils.hashTokenSHA256(identifier);
    // 1. Enforce Cooldown and Hourly Sliding Window Limits First
    await this.rateLimitService.checkAndRecordRequest(hashedIdentifier, type);

    const rawOtp = this.securityUtils.generate6DigitOTP();
    const hashedOtp = this.securityUtils.hashTokenSHA256(rawOtp);

    await this.tokenRepo.setOtp(hashedIdentifier, type, hashedOtp, payload);

    return rawOtp;
  }

  async verifyAndConsumeOTP(
    identifier: string,
    rawOtp: string,
    type: ActionTokenType,
  ): Promise<IActionTokenPayload | null> {
    const hashedIdentifier = this.securityUtils.hashTokenSHA256(identifier);
    const otpData = await this.tokenRepo.getOtp(hashedIdentifier, type);
    if (!otpData) return null;

    const hashedInput = this.securityUtils.hashTokenSHA256(rawOtp);

    if (otpData.hashedOtp !== hashedInput) {
      otpData.attempts += 1;
      
      if (otpData.attempts >= 3) {
        await this.tokenRepo.deleteOtp(hashedIdentifier, type);
        throw new AppError(429, "Too many failed attempts. Please request a new code.");
      } else {
        await this.tokenRepo.incrementAttempts(hashedIdentifier, type, otpData);
        throw new AppError(400, "Invalid code.");
      }
    }

    await this.tokenRepo.deleteOtp(hashedIdentifier, type);

    return otpData.payload;
  }
}
