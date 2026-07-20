import { Request, Response } from "express";
import { IdentityService } from "../services/identity.service";
import { SessionService } from "../services/session.service";
import { PasswordService } from "../services/password.service";
import { catchAsync } from "../../../middlewares/catchAsync";
import {
  signupSchema,
  loginSchema,
  forgotPasswordSchema,
  passwordResetSchema,
  verifyEmailSchema,
  refreshTokenSchema,
} from "../validators/auth.validator";
import { toPublicUser } from "../dtos/auth.dto";
import { AuthRequest } from "../../../shared/types/auth.types";

export class AuthController {
  constructor(
    private readonly identityService: IdentityService,
    private readonly sessionService: SessionService,
    private readonly passwordService: PasswordService,
  ) {}

  private sendRefreshTokenCookie(res: Response, token: string) {
    const cookieOptions = {
      expires: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000),
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
    };

    res.cookie("refreshToken", token, cookieOptions);
  }

  private clearRefreshTokenCookie(res: Response) {
    res.cookie("refreshToken", "", {
      httpOnly: true,
      expires: new Date(0),
      secure: process.env.NODE_ENV === "production",
    });
  }

  public createUser = catchAsync(async (req: Request, res: Response) => {
    const validatedData = signupSchema.parse(req);

    const user = await this.identityService.registerUser(validatedData.body);

    res.status(201).json({
      status: "success",
      data: toPublicUser(user),
    });
  });

  public login = catchAsync(async (req: Request, res: Response) => {
    const validatedData = loginSchema.parse(req);

    const { user, accessToken, refreshToken } =
      await this.sessionService.loginWithEmailAndPassword(validatedData.body);

    this.sendRefreshTokenCookie(res, refreshToken);

    res.status(200).json({
      status: "success",
      data: {
        user: toPublicUser(user),
        accessToken,
      },
    });
  });

  public getrefreshToken = catchAsync(async (req: Request, res: Response) => {
    const validatedData = refreshTokenSchema.parse(req);

    const { refreshToken } = validatedData.cookies;

    const result = await this.sessionService.rotateRefreshToken(refreshToken);

    this.sendRefreshTokenCookie(res, result.refreshToken);

    res.status(200).json({
      status: "success",
      data: {
        user: toPublicUser(result.user),
        accessToken: result.accessToken,
      },
    });
  });

  public forgotPassword = catchAsync(async (req: Request, res: Response) => {
    const validatedData = forgotPasswordSchema.parse(req);

    await this.passwordService.forgotPassword(validatedData.body);

    res.status(200).json({
      status: "success",
      message:
        "If an account with that email exists, a reset link will be sent.",
    });
  });

  public resetPassword = catchAsync(async (req: Request, res: Response) => {
    const validatedData = passwordResetSchema.parse(req);

    const { email, otp, password } = validatedData.body;

    await this.passwordService.resetPassword(email, otp, password);

    res.status(200).json({
      status: "success",
      message:
        "Password has been reset successfully. You can now log in with your new password.",
    });
  });

  public verifyEmail = catchAsync(async (req: Request, res: Response) => {
    const validatedData = verifyEmailSchema.parse(req);

    const { email, otp } = validatedData.body;

    await this.identityService.verifyEmail(email, otp);

    res.status(200).json({
      status: "success",
      message:
        "Email verified successfully! You can now use all features of the system.",
    });
  });

  public logout = catchAsync(async (req: AuthRequest, res: Response) => {
    const validatedData = refreshTokenSchema.parse(req);

    const { refreshToken } = validatedData.cookies;

    await this.sessionService.logout(refreshToken);
    this.clearRefreshTokenCookie(res);

    res.status(204).send();
  });

  public logoutFromAllDevices = catchAsync(
    async (req: AuthRequest, res: Response) => {
      await this.sessionService.logoutFromAllDevices(req.user.id);
      this.clearRefreshTokenCookie(res);

      res.status(204).send();
    },
  );
}
