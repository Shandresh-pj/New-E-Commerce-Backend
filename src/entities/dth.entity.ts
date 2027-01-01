import {
  Entity,
  Column,
  Index,
  ManyToOne,
  JoinColumn,
} from "typeorm";
import { AbstractBaseEntity } from "./base/base.entity";
import { User } from "./user";

export type DthBoxStatus = "Active" | "Low Balance" | "Suspended";
export type DthTransactionType = "recharge" | "pack_change" | "addon" | "refund";
export type DthTransactionStatus = "Success" | "Pending" | "Failed";
export type DthTicketStatus = "Open" | "In Progress" | "Resolved";
export type DthWalletTxnType = "topup" | "recharge_debit" | "commission_credit" | "refund";
export type DthPaymentPurpose = "customer_recharge" | "dealer_wallet_topup" | "pack_change";
export type DthPaymentStatus = "created" | "verified" | "failed" | "refunded";
export type DthRefreshLogType = "quick" | "heavy" | "stb_reset";
export type DthRefreshLogStatus =
  | "NOT_CONFIGURED"
  | "UNSUPPORTED"
  | "VALIDATION_FAILED"
  | "SUBMITTED"
  | "ACCEPTED"
  | "PENDING"
  | "EXECUTED"
  | "FAILED"
  | "TIMEOUT"
  | "UNKNOWN";

// ── 1. DTH Connections (Customer/Dealer linked TVs) ──────────────────────────
@Entity("dth_connections")
@Index(["user_id"])
@Index(["operatorId", "subscriberId"])
export class DthConnection extends AbstractBaseEntity {
  @Column({ type: "int" })
  user_id!: number;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn({ name: "user_id" })
  user!: User;

  @Column({ type: "varchar", length: 120 })
  nickname!: string;

  @Column({ type: "varchar", length: 32 })
  operatorId!: string;

  @Column({ type: "varchar", length: 32 })
  subscriberId!: string;

  @Column({ type: "varchar", length: 40, nullable: true })
  vcNumber!: string | null;

  @Column({ type: "varchar", length: 120, nullable: true })
  stbModel!: string | null;

  @Column({ type: "varchar", length: 24, default: "Active" })
  boxStatus!: DthBoxStatus;

  @Column({ type: "int", default: 88 })
  signalQuality!: number;

  @Column({ type: "decimal", precision: 12, scale: 2, default: 0 })
  balance!: number;

  @Column({ type: "varchar", length: 40 })
  validUntil!: string; // ISO date string

  @Column({ type: "decimal", precision: 12, scale: 2, default: 365 })
  monthlyBurn!: number;

  @Column({ type: "varchar", length: 80 })
  activePackId!: string;

  @Column({ type: "json", nullable: true })
  addonChannelIds!: string[] | null;

  @Column({ type: "boolean", default: false })
  autoPay!: boolean;

  @Column({ type: "varchar", length: 40, nullable: true })
  lastSignalRefresh!: string | null;

  @Column({ type: "boolean", default: false })
  isDefault!: boolean;
}

// ── 2. DTH Dealer Profile ────────────────────────────────────────────────────
@Entity("dth_dealer_profiles")
export class DthDealerProfile extends AbstractBaseEntity {
  @Column({ type: "int", unique: true })
  user_id!: number;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn({ name: "user_id" })
  user!: User;

  @Column({ type: "varchar", length: 32, unique: true })
  dealerId!: string;

  @Column({ type: "varchar", length: 180 })
  shopName!: string;

  @Column({ type: "decimal", precision: 14, scale: 2, default: 0 })
  walletBalance!: number;

  @Column({ type: "decimal", precision: 6, scale: 4, default: 0.025 })
  commissionRate!: number;

  @Column({ type: "int", default: 0 })
  todayRecharges!: number;

  @Column({ type: "decimal", precision: 14, scale: 2, default: 0 })
  todayVolume!: number;

  @Column({ type: "decimal", precision: 12, scale: 2, default: 0 })
  todayCommission!: number;

  @Column({ type: "varchar", length: 16, nullable: true })
  statsDate!: string | null; // YYYY-MM-DD (UTC)
}

// ── 3. Dealer Customer Lookup Directory ──────────────────────────────────────
@Entity("dth_dealer_lookups")
@Index(["dealer_user_id", "operatorId", "subscriberId"], { unique: true })
@Index(["dealer_user_id"])
export class DthDealerLookup extends AbstractBaseEntity {
  @Column({ type: "int" })
  dealer_user_id!: number;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn({ name: "dealer_user_id" })
  dealer!: User;

  @Column({ type: "varchar", length: 32 })
  operatorId!: string;

  @Column({ type: "varchar", length: 32 })
  subscriberId!: string;

  @Column({ type: "varchar", length: 140 })
  customerName!: string;

  @Column({ type: "varchar", length: 40, nullable: true })
  mobileMasked!: string | null;

  @Column({ type: "varchar", length: 100, nullable: true })
  city!: string | null;

  @Column({ type: "varchar", length: 40, nullable: true })
  vcNumber!: string | null;

  @Column({ type: "varchar", length: 120, nullable: true })
  stbModel!: string | null;

  @Column({ type: "varchar", length: 24, default: "Active" })
  boxStatus!: DthBoxStatus;

  @Column({ type: "int", default: 85 })
  signalQuality!: number;

  @Column({ type: "decimal", precision: 12, scale: 2, default: 0 })
  balance!: number;

  @Column({ type: "varchar", length: 40 })
  validUntil!: string;

  @Column({ type: "decimal", precision: 12, scale: 2, default: 365 })
  monthlyBurn!: number;

  @Column({ type: "varchar", length: 140, default: "Hindi Family HD" })
  activePackName!: string;

  @Column({ type: "int", default: 0 })
  addonCount!: number;

  @Column({ type: "int", default: 68 })
  channelCount!: number;

  @Column({ type: "varchar", length: 40, nullable: true })
  lastRechargeDate!: string | null;

  @Column({ type: "decimal", precision: 12, scale: 2, default: 0 })
  lastRechargeAmount!: number;

  @Column({ type: "varchar", length: 40, nullable: true })
  lastSignalRefresh!: string | null;

  @Column({ type: "decimal", precision: 12, scale: 2, default: 499 })
  recommendedAmount!: number;

  @Column({ type: "boolean", default: false })
  isSaved!: boolean;

  @Column({ type: "boolean", default: false })
  isSimulated!: boolean;

  @Column({ type: "varchar", length: 40 })
  lookedUpAt!: string;
}

// ── 4. DTH Combo Packs Catalog ───────────────────────────────────────────────
@Entity("dth_packs")
export class DthPack extends AbstractBaseEntity {
  @Column({ type: "varchar", length: 80, unique: true })
  code!: string;

  @Column({ type: "varchar", length: 160 })
  name!: string;

  @Column({ type: "text" })
  description!: string;

  @Column({ type: "decimal", precision: 10, scale: 2 })
  monthlyPrice!: number;

  @Column({ type: "int", default: 0 })
  channelCount!: number;

  @Column({ type: "int", default: 0 })
  hdCount!: number;

  @Column({ type: "varchar", length: 80 })
  language!: string;

  @Column({ type: "varchar", length: 60, nullable: true })
  tag!: string | null;

  @Column({ type: "varchar", length: 24, default: "#2563EB" })
  badgeColor!: string;

  @Column({ type: "json", nullable: true })
  highlights!: string[] | null;

  @Column({ type: "json", nullable: true })
  includedChannelIds!: string[] | null;

  @Column({ type: "boolean", default: true })
  isActive!: boolean;
}

// ── 5. DTH A-la-Carte Channels Catalog ───────────────────────────────────────
@Entity("dth_channels")
export class DthChannel extends AbstractBaseEntity {
  @Column({ type: "varchar", length: 80, unique: true })
  code!: string;

  @Column({ type: "varchar", length: 160 })
  name!: string;

  @Column({ type: "int" })
  channelNumber!: number;

  @Column({ type: "varchar", length: 60 })
  category!: string;

  @Column({ type: "varchar", length: 60 })
  language!: string;

  @Column({ type: "boolean", default: false })
  isHD!: boolean;

  @Column({ type: "decimal", precision: 8, scale: 2 })
  price!: number;

  @Column({ type: "varchar", length: 12 })
  shortCode!: string;

  @Column({ type: "varchar", length: 24, default: "#2563EB" })
  color!: string;

  @Column({ type: "boolean", default: true })
  isActive!: boolean;
}

// ── 6. DTH Transactions (Recharges, Pack Changes, Add-ons) ───────────────────
@Entity("dth_transactions")
@Index(["user_id"])
@Index(["dealer_user_id"])
@Index(["idempotencyKey"])
export class DthTransaction extends AbstractBaseEntity {
  @Column({ type: "int" })
  user_id!: number;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn({ name: "user_id" })
  user!: User;

  @Column({ type: "int", nullable: true })
  connection_id!: number | null;

  @ManyToOne(() => DthConnection, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "connection_id" })
  connection!: DthConnection | null;

  @Column({ type: "int", nullable: true })
  dealer_user_id!: number | null;

  @Column({ type: "varchar", length: 160 })
  connectionName!: string;

  @Column({ type: "varchar", length: 32 })
  operatorId!: string;

  @Column({ type: "varchar", length: 32 })
  subscriberId!: string;

  @Column({ type: "varchar", length: 32 })
  type!: DthTransactionType;

  @Column({ type: "varchar", length: 200 })
  title!: string;

  @Column({ type: "decimal", precision: 12, scale: 2 })
  amount!: number;

  @Column({ type: "decimal", precision: 12, scale: 2, default: 0 })
  discount!: number;

  @Column({ type: "varchar", length: 40, nullable: true })
  promoCode!: string | null;

  @Column({ type: "decimal", precision: 12, scale: 2, default: 0 })
  commission!: number;

  @Column({ type: "varchar", length: 40 })
  paymentMethod!: string;

  @Column({ type: "varchar", length: 24, default: "Pending" })
  status!: DthTransactionStatus;

  @Column({ type: "int", nullable: true })
  validityAddedDays!: number | null;

  @Column({ type: "varchar", length: 80, unique: true })
  referenceId!: string;

  @Column({ type: "varchar", length: 120, nullable: true })
  providerRef!: string | null;

  @Column({ type: "varchar", length: 120, nullable: true })
  idempotencyKey!: string | null;

  @Column({ type: "boolean", default: false })
  isSimulated!: boolean;
}

// ── 7. DTH Support Tickets ───────────────────────────────────────────────────
@Entity("dth_tickets")
@Index(["user_id"])
export class DthTicket extends AbstractBaseEntity {
  @Column({ type: "varchar", length: 40, unique: true })
  ticketCode!: string;

  @Column({ type: "int" })
  user_id!: number;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn({ name: "user_id" })
  user!: User;

  @Column({ type: "int", nullable: true })
  connection_id!: number | null;

  @ManyToOne(() => DthConnection, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "connection_id" })
  connection!: DthConnection | null;

  @Column({ type: "varchar", length: 160 })
  connectionName!: string;

  @Column({ type: "varchar", length: 80 })
  category!: string;

  @Column({ type: "text" })
  description!: string;

  @Column({ type: "varchar", length: 24, default: "Open" })
  status!: DthTicketStatus;

  @Column({ type: "varchar", length: 160, nullable: true })
  etaText!: string | null;
}

// ── 8. Dealer Wallet Ledger (Immutable audit entries) ────────────────────────
@Entity("dth_wallet_transactions")
@Index(["dealer_user_id"])
export class DthWalletTransaction extends AbstractBaseEntity {
  @Column({ type: "int" })
  dealer_user_id!: number;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn({ name: "dealer_user_id" })
  dealer!: User;

  @Column({ type: "varchar", length: 32 })
  type!: DthWalletTxnType;

  @Column({ type: "decimal", precision: 14, scale: 2 })
  amount!: number;

  @Column({ type: "decimal", precision: 14, scale: 2 })
  balanceBefore!: number;

  @Column({ type: "decimal", precision: 14, scale: 2 })
  balanceAfter!: number;

  @Column({ type: "varchar", length: 80, unique: true })
  referenceId!: string;

  @Column({ type: "varchar", length: 240, nullable: true })
  description!: string | null;

  @Column({ type: "varchar", length: 120, nullable: true })
  idempotencyKey!: string | null;
}

// ── 9. DTH Payments (Razorpay / Verified Gateway Tracking) ───────────────────
@Entity("dth_payments")
@Index(["user_id"])
@Index(["razorpayOrderId"])
export class DthPayment extends AbstractBaseEntity {
  @Column({ type: "int" })
  user_id!: number;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn({ name: "user_id" })
  user!: User;

  @Column({ type: "varchar", length: 40 })
  purpose!: DthPaymentPurpose;

  @Column({ type: "decimal", precision: 14, scale: 2 })
  amount!: number;

  @Column({ type: "varchar", length: 10, default: "INR" })
  currency!: string;

  @Column({ type: "varchar", length: 40, default: "Razorpay" })
  method!: string;

  @Column({ type: "varchar", length: 100, nullable: true })
  razorpayOrderId!: string | null;

  @Column({ type: "varchar", length: 100, nullable: true })
  razorpayPaymentId!: string | null;

  @Column({ type: "varchar", length: 160, nullable: true })
  referenceId!: string | null;

  @Column({ type: "varchar", length: 24, default: "created" })
  status!: DthPaymentStatus;

  @Column({ type: "json", nullable: true })
  metadata!: Record<string, any> | null;
}

// ── 10. DTH Signal Refresh Audit Log (Real status tracking, never fake) ──────
@Entity("dth_signal_refresh_logs")
@Index(["user_id"])
@Index(["dealer_user_id"])
@Index(["operatorId", "subscriberId"])
@Index(["idempotencyKey"])
export class DthSignalRefreshLog extends AbstractBaseEntity {
  @Column({ type: "varchar", length: 64, unique: true })
  refreshCode!: string;

  @Column({ type: "int" })
  user_id!: number;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn({ name: "user_id" })
  user!: User;

  @Column({ type: "int", nullable: true })
  dealer_user_id!: number | null;

  @Column({ type: "int", nullable: true })
  connection_id!: number | null;

  @ManyToOne(() => DthConnection, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "connection_id" })
  connection!: DthConnection | null;

  @Column({ type: "varchar", length: 32 })
  subscriberId!: string;

  @Column({ type: "varchar", length: 32 })
  operatorId!: string;

  @Column({ type: "varchar", length: 24, default: "heavy" })
  refreshType!: DthRefreshLogType;

  @Column({ type: "varchar", length: 64 })
  providerName!: string;

  @Column({ type: "varchar", length: 120, nullable: true })
  providerRef!: string | null;

  @Column({ type: "varchar", length: 32, default: "UNKNOWN" })
  status!: DthRefreshLogStatus;

  @Column({ type: "boolean", default: false })
  isSimulated!: boolean;

  @Column({ type: "varchar", length: 120, nullable: true })
  idempotencyKey!: string | null;

  @Column({ type: "varchar", length: 40, nullable: true })
  ticketCode!: string | null;

  @Column({ type: "text", nullable: true })
  failureReason!: string | null;

  @Column({ type: "varchar", length: 40 })
  requestedAt!: string;

  @Column({ type: "varchar", length: 40, nullable: true })
  respondedAt!: string | null;

  @Column({ type: "varchar", length: 40, nullable: true })
  completedAt!: string | null;
}
