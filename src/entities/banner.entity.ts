import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
  ManyToOne,
  OneToMany,
  JoinColumn,
} from "typeorm";
import { Category } from "./category";
import { User } from "./user";

export enum BannerType {
  PROMOTIONAL = "promotional",
  CATEGORY = "category",
  PRODUCT = "product",
  CAMPAIGN = "campaign",
  SEASONAL = "seasonal",
  CUSTOM = "custom",
}

export enum BannerRedirectType {
  CATEGORY = "category",
  SUBCATEGORY = "subcategory",
  PRODUCT = "product",
  INTERNAL_PAGE = "internal_page",
  EXTERNAL_URL = "external_url",
}

export enum BannerDisplayPlatform {
  WEB = "web",
  MOBILE = "mobile",
  BOTH = "both",
}

export enum BannerStatus {
  ACTIVE = "active",
  INACTIVE = "inactive",
  SCHEDULED = "scheduled",
  EXPIRED = "expired",
}

export enum BannerEventType {
  IMPRESSION = "impression",
  CLICK = "click",
}

@Entity("banners")
@Index("IDX_banners_status", ["status"])
@Index("IDX_banners_platform", ["display_platform"])
@Index("IDX_banners_order", ["display_order"])
@Index("IDX_banners_dates", ["start_date", "end_date"])
@Index("IDX_banners_primary_cat", ["primary_category_id"])
@Index("IDX_banners_sub_cat", ["subcategory_id"])
export class Banner {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: "varchar", length: 200 })
  title!: string;

  @Column({ type: "text", nullable: true })
  description!: string | null;

  @Column({ type: "varchar", length: 1000, nullable: true })
  desktop_image_url!: string | null;

  @Column({ type: "varchar", length: 1000, nullable: true })
  mobile_image_url!: string | null;

  @Column({ type: "varchar", length: 1000, nullable: true })
  tablet_image_url!: string | null;

  @Column({ type: "varchar", length: 40, default: BannerType.PROMOTIONAL })
  banner_type!: BannerType;

  @Column({ type: "varchar", length: 40, default: BannerRedirectType.INTERNAL_PAGE })
  redirect_type!: BannerRedirectType;

  @Column({ type: "int", nullable: true })
  redirect_target_id!: number | null;

  @Column({ type: "varchar", length: 1000, nullable: true })
  redirect_url!: string | null;

  @Column({ type: "int", nullable: true })
  primary_category_id!: number | null;

  @Column({ type: "int", nullable: true })
  subcategory_id!: number | null;

  @Column({ type: "varchar", length: 20, default: BannerDisplayPlatform.BOTH })
  display_platform!: BannerDisplayPlatform;

  @Column({ type: "int", default: 0 })
  display_order!: number;

  @Column({ type: "timestamp", nullable: true })
  start_date!: Date | null;

  @Column({ type: "timestamp", nullable: true })
  end_date!: Date | null;

  @Column({ type: "varchar", length: 20, default: BannerStatus.INACTIVE })
  status!: BannerStatus;

  /**
   * When true, the automated scheduler MUST NOT automatically reactivate this banner
   * even if current UTC time is inside [start_date, end_date].
   */
  @Column({ type: "boolean", default: false })
  manually_deactivated!: boolean;

  @Column({ type: "varchar", length: 150, nullable: true })
  campaign_name!: string | null;

  @Column({ type: "varchar", length: 150, nullable: true })
  internal_ref!: string | null;

  @Column({ type: "simple-json", nullable: true })
  image_metadata!: Record<string, any> | null;

  @Column({ type: "int", nullable: true })
  created_by!: number | null;

  @Column({ type: "int", nullable: true })
  updated_by!: number | null;

  @CreateDateColumn({ name: "created_at" })
  created_at!: Date;

  @UpdateDateColumn({ name: "updated_at" })
  updated_at!: Date;

  // ── Relations ────────────────────────────────────────────────────────
  @ManyToOne(() => Category, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "primary_category_id" })
  primaryCategory!: Category | null;

  @ManyToOne(() => Category, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "subcategory_id" })
  subcategory!: Category | null;

  @ManyToOne(() => User, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "created_by" })
  creator!: User | null;

  @ManyToOne(() => User, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "updated_by" })
  updater!: User | null;

  @OneToMany(() => BannerCategory, (bc) => bc.banner, { cascade: true })
  categoryMappings!: BannerCategory[];

  @OneToMany(() => BannerAnalyticsEvent, (ev) => ev.banner)
  analyticsEvents!: BannerAnalyticsEvent[];
}

@Entity("banner_categories")
@Index("UQ_banner_category", ["banner_id", "category_id"], { unique: true })
@Index("IDX_banner_categories_banner", ["banner_id"])
@Index("IDX_banner_categories_category", ["category_id"])
export class BannerCategory {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: "int" })
  banner_id!: number;

  @Column({ type: "int" })
  category_id!: number;

  @Column({ type: "boolean", default: false })
  is_primary!: boolean;

  @CreateDateColumn({ name: "created_at" })
  created_at!: Date;

  @ManyToOne(() => Banner, (b) => b.categoryMappings, { onDelete: "CASCADE" })
  @JoinColumn({ name: "banner_id" })
  banner!: Banner;

  @ManyToOne(() => Category, { onDelete: "CASCADE" })
  @JoinColumn({ name: "category_id" })
  category!: Category;
}

@Entity("banner_analytics_events")
@Index("IDX_banner_analytics_banner", ["banner_id"])
@Index("IDX_banner_analytics_type", ["event_type"])
@Index("IDX_banner_analytics_platform", ["platform"])
@Index("IDX_banner_analytics_created", ["created_at"])
@Index("IDX_banner_analytics_category", ["category_id"])
@Index("IDX_banner_analytics_dedup", ["banner_id", "event_type", "session_id", "created_at"])
export class BannerAnalyticsEvent {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: "int" })
  banner_id!: number;

  @Column({ type: "varchar", length: 20 })
  event_type!: BannerEventType;

  @Column({ type: "varchar", length: 20, default: "web" })
  platform!: string;

  @Column({ type: "varchar", length: 128, nullable: true })
  session_id!: string | null;

  @Column({ type: "int", nullable: true })
  category_id!: number | null;

  @Column({ type: "varchar", length: 150, nullable: true })
  campaign_name!: string | null;

  @CreateDateColumn({ name: "created_at" })
  created_at!: Date;

  @ManyToOne(() => Banner, (b) => b.analyticsEvents, { onDelete: "CASCADE" })
  @JoinColumn({ name: "banner_id" })
  banner!: Banner;
}

@Entity("banner_audit_logs")
@Index("IDX_banner_audit_banner", ["banner_id"])
@Index("IDX_banner_audit_created", ["created_at"])
export class BannerAuditLog {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: "int", nullable: true })
  banner_id!: number | null;

  @Column({ type: "varchar", length: 60 })
  action!: string;

  @Column({ type: "int", nullable: true })
  performed_by!: number | null;

  @Column({ type: "varchar", length: 200, nullable: true })
  performed_by_email!: string | null;

  @Column({ type: "simple-json", nullable: true })
  changes!: Record<string, any> | null;

  @Column({ type: "varchar", length: 64, nullable: true })
  ip_address!: string | null;

  @CreateDateColumn({ name: "created_at" })
  created_at!: Date;
}

@Entity("banner_settings")
export class BannerSetting {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: "varchar", length: 100, unique: true })
  key!: string;

  @Column({ type: "text" })
  value!: string;

  @Column({ type: "varchar", length: 300, nullable: true })
  description!: string | null;

  @Column({ type: "int", nullable: true })
  updated_by!: number | null;

  @UpdateDateColumn({ name: "updated_at" })
  updated_at!: Date;
}
