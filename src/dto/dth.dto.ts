import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from "class-validator";
import {
  DTH_ALLOWED_REGISTER_TYPES,
  DTH_BILLING,
  DTH_OPERATOR_IDS,
} from "../services/dth/dth.constants";

export class DthRegisterDto {
  @IsString()
  @IsNotEmpty({ message: "Full name is required" })
  @MaxLength(120)
  name!: string;

  @IsEmail({}, { message: "Valid email address is required" })
  email!: string;

  @IsString()
  @MinLength(6, { message: "Password must be at least 6 characters" })
  @MaxLength(100)
  password!: string;

  @IsOptional()
  @IsString()
  @Matches(/^[0-9+\-\s]{10,16}$/, { message: "Enter a valid mobile number" })
  mobilenumber?: string;

  @IsIn(DTH_ALLOWED_REGISTER_TYPES, {
    message: "Account type must be explicitly selected: Dth-Delar or Dth-Customer",
  })
  userType!: (typeof DTH_ALLOWED_REGISTER_TYPES)[number];

  @ValidateIf((o) => o.userType === "Dth-Delar")
  @IsString()
  @IsNotEmpty({ message: "Shop / Agency Name is required for Dth-Delar accounts" })
  @MaxLength(180)
  shopName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string;
}

export class DthCreateConnectionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  nickname!: string;

  @IsIn(DTH_OPERATOR_IDS, { message: "Invalid DTH operator" })
  operatorId!: string;

  @IsString()
  @Matches(/^[0-9]{9,11}$/, { message: "Subscriber / VC / Smart Card number must be 9 to 11 digits" })
  subscriberId!: string;
}

export class DthUpdatePackDto {
  @IsString()
  @IsNotEmpty()
  packId!: string;

  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  addonChannelIds!: string[];

  @IsOptional()
  @IsIn(["UPI", "Card", "NetBanking", "Wallet"])
  paymentMethod?: string;
}

export class DthSignalRefreshDto {
  @IsOptional()
  @IsNumber()
  connectionId?: number;

  @IsOptional()
  @IsString()
  @Matches(/^[0-9]{9,13}$/, { message: "Subscriber ID must be 9 to 13 digits" })
  subscriberId?: string;

  @IsOptional()
  @IsIn(DTH_OPERATOR_IDS)
  operatorId?: string;

  @IsOptional()
  @IsIn(["quick", "heavy", "stb_reset"], {
    message: "refreshType must be quick, heavy, or stb_reset",
  })
  refreshType?: "quick" | "heavy" | "stb_reset";

  @IsOptional()
  @IsString()
  @MaxLength(40)
  ticketCode?: string;
}

export class DthCustomerRechargeDto {
  @IsNumber()
  connectionId!: number;

  @IsNumber()
  @Min(DTH_BILLING.MIN_RECHARGE_AMOUNT)
  @Max(DTH_BILLING.MAX_RECHARGE_AMOUNT)
  amount!: number;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  promoCode?: string;

  @IsIn(["UPI", "Card", "NetBanking", "Wallet"])
  paymentMethod!: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  title?: string;

  @IsOptional()
  @IsString()
  razorpay_order_id?: string;

  @IsOptional()
  @IsString()
  razorpay_payment_id?: string;

  @IsOptional()
  @IsString()
  razorpay_signature?: string;
}

export class DthDealerSaveCustomerDto {
  @IsString()
  @Matches(/^[0-9]{9,11}$/)
  subscriberId!: string;

  @IsIn(DTH_OPERATOR_IDS)
  operatorId!: string;
}

export class DthDealerWalletTopupOrderDto {
  @IsNumber()
  @Min(DTH_BILLING.MIN_WALLET_TOPUP)
  @Max(DTH_BILLING.MAX_WALLET_TOPUP)
  amount!: number;
}

export class DthDealerWalletTopupVerifyDto {
  @IsNumber()
  @Min(DTH_BILLING.MIN_WALLET_TOPUP)
  @Max(DTH_BILLING.MAX_WALLET_TOPUP)
  amount!: number;

  @IsOptional()
  @IsString()
  razorpay_order_id?: string;

  @IsOptional()
  @IsString()
  razorpay_payment_id?: string;

  @IsOptional()
  @IsString()
  razorpay_signature?: string;
}

export class DthDealerRechargeDto {
  @IsString()
  @Matches(/^[0-9]{9,11}$/)
  subscriberId!: string;

  @IsIn(DTH_OPERATOR_IDS)
  operatorId!: string;

  @IsNumber()
  @Min(DTH_BILLING.MIN_RECHARGE_AMOUNT)
  @Max(DTH_BILLING.MAX_RECHARGE_AMOUNT)
  amount!: number;

  @IsIn(["UPI", "Card", "NetBanking", "Wallet"])
  paymentMethod!: string;

  @IsBoolean()
  useDealerWallet!: boolean;
}

export class DthCreateTicketDto {
  @IsNumber()
  connectionId!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  category!: string;

  @IsString()
  @MinLength(6, { message: "Please provide at least 6 characters describing the issue" })
  @MaxLength(1500)
  description!: string;
}

// ── Admin Console DTOs ───────────────────────────────────────────────────────
export class DthAdminUpdateCommissionDto {
  @IsNumber()
  @Min(0)
  @Max(0.25, { message: "Commission rate cannot exceed 25% (0.25)" })
  commissionRate!: number;
}

export class DthAdminWalletAdjustDto {
  @IsNumber()
  @Min(-100000)
  @Max(100000)
  amount!: number;

  @IsString()
  @IsNotEmpty({ message: "Reason / note is required for audited wallet adjustments" })
  @MaxLength(200)
  reason!: string;
}

export class DthAdminTicketStatusDto {
  @IsIn(["Open", "In Progress", "Resolved"])
  status!: "Open" | "In Progress" | "Resolved";

  @IsOptional()
  @IsString()
  @MaxLength(160)
  etaText?: string;
}

export class DthAdminPackDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  code!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name!: string;

  @IsString()
  @IsNotEmpty()
  description!: string;

  @IsNumber()
  @Min(0)
  monthlyPrice!: number;

  @IsNumber()
  @Min(0)
  channelCount!: number;

  @IsNumber()
  @Min(0)
  hdCount!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  language!: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  tag?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(24)
  badgeColor?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  highlights?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  includedChannelIds?: string[];

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class DthAdminChannelDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  code!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name!: string;

  @IsNumber()
  @Min(1)
  channelNumber!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  category!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  language!: string;

  @IsBoolean()
  isHD!: boolean;

  @IsNumber()
  @Min(0)
  price!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(12)
  shortCode!: string;

  @IsOptional()
  @IsString()
  @MaxLength(24)
  color?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class DthAdminCreateDealerDto {
  @IsString()
  @IsNotEmpty({ message: "Owner name is required" })
  @MaxLength(120)
  name!: string;

  @IsEmail({}, { message: "Valid email address is required" })
  email!: string;

  @IsString()
  @MinLength(6, { message: "Password must be at least 6 characters" })
  @MaxLength(100)
  password!: string;

  @IsOptional()
  @IsString()
  @Matches(/^[0-9+\-\s]{10,16}$/, { message: "Enter a valid mobile number" })
  mobilenumber?: string;

  @IsString()
  @IsNotEmpty({ message: "Shop / Agency Name is required" })
  @MaxLength(180)
  shopName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(0.25)
  commissionRate?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100000)
  initialWalletBalance?: number;
}

export class DthAdminUpdateDealerDto {
  @IsOptional()
  @IsString()
  @MaxLength(180)
  shopName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  ownerName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  mobilenumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(0.25)
  commissionRate?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class DthAdminCreateConnectionDto {
  @IsNumber()
  userId!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  nickname!: string;

  @IsIn(DTH_OPERATOR_IDS, { message: "Invalid DTH operator" })
  operatorId!: string;

  @IsString()
  @Matches(/^[0-9]{9,11}$/, { message: "Subscriber / VC / Smart Card number must be 9 to 11 digits" })
  subscriberId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  activePackId?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  balance?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  monthlyBurn?: number;

  @IsOptional()
  @IsIn(["Active", "Low Balance", "Suspended"])
  boxStatus?: "Active" | "Low Balance" | "Suspended";

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  signalQuality?: number;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  validUntil?: string;

  @IsOptional()
  @IsBoolean()
  autoPay?: boolean;
}

export class DthAdminUpdateConnectionDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  nickname?: string;

  @IsOptional()
  @IsIn(DTH_OPERATOR_IDS, { message: "Invalid DTH operator" })
  operatorId?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[0-9]{9,11}$/, { message: "Subscriber / VC / Smart Card number must be 9 to 11 digits" })
  subscriberId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  activePackId?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  balance?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  monthlyBurn?: number;

  @IsOptional()
  @IsIn(["Active", "Low Balance", "Suspended"])
  boxStatus?: "Active" | "Low Balance" | "Suspended";

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  signalQuality?: number;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  validUntil?: string;

  @IsOptional()
  @IsBoolean()
  autoPay?: boolean;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class DthAdminUpdateTransactionStatusDto {
  @IsIn(["Success", "Pending", "Failed"])
  status!: "Success" | "Pending" | "Failed";
}

export class DthAdminCreateTicketDto {
  @IsNumber()
  userId!: number;

  @IsOptional()
  @IsNumber()
  connectionId?: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  category!: string;

  @IsString()
  @MinLength(6, { message: "Please provide at least 6 characters describing the issue" })
  @MaxLength(1500)
  description!: string;

  @IsOptional()
  @IsIn(["Open", "In Progress", "Resolved"])
  status?: "Open" | "In Progress" | "Resolved";

  @IsOptional()
  @IsString()
  @MaxLength(160)
  etaText?: string;
}

export class DthAdminUpdateTicketDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  category?: string;

  @IsOptional()
  @IsString()
  @MinLength(6)
  @MaxLength(1500)
  description?: string;

  @IsOptional()
  @IsIn(["Open", "In Progress", "Resolved"])
  status?: "Open" | "In Progress" | "Resolved";

  @IsOptional()
  @IsString()
  @MaxLength(160)
  etaText?: string;
}

export class DthUniversalLookupDto {
  @IsString()
  @Matches(/^[0-9]{9,13}$/, { message: "Subscriber / VC / Smart Card number must be 9 to 13 digits" })
  subscriberId!: string;

  @IsOptional()
  @IsIn([...DTH_OPERATOR_IDS, "auto"], { message: "Invalid DTH operator" })
  operatorId?: string;

  @IsOptional()
  @IsBoolean()
  forceRefresh?: boolean;

  @IsOptional()
  @IsBoolean()
  includePlans?: boolean;
}
