import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
  OneToMany,
  OneToOne,
  ManyToOne,
  JoinColumn
} from "typeorm";

export enum FestivalCategory {
  NATIONAL = "NATIONAL",
  HINDU = "HINDU",
  MUSLIM = "MUSLIM",
  CHRISTIAN = "CHRISTIAN",
  SIKH = "SIKH",
  BUDDHIST = "BUDDHIST",
  JAIN = "JAIN",
  REGIONAL = "REGIONAL",
  SECULAR = "SECULAR"
}

@Entity("festival_sources")
export class FestivalSource {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: "varchar", length: 200 })
  provider_name!: string;

  @Column({ type: "varchar", length: 500, nullable: true })
  source_url?: string;

  @Column({ type: "varchar", length: 100, default: "SVK நிர்வாகம்" })
  verified_by!: string;

  @Column({ type: "timestamp", default: () => "CURRENT_TIMESTAMP" })
  last_verified_at!: Date;

  @Column({ type: "text", nullable: true })
  license_info?: string;

  @CreateDateColumn()
  created_at!: Date;

  @UpdateDateColumn()
  updated_at!: Date;
}

@Entity("festivals")
export class Festival {
  @PrimaryGeneratedColumn()
  id!: number;

  @Index({ unique: true })
  @Column({ type: "varchar", length: 100 })
  slug!: string;

  @Column({ type: "varchar", length: 200 })
  name!: string;

  @Column({ type: "varchar", length: 200, nullable: true })
  native_name?: string;

  @Index()
  @Column({
    type: "varchar",
    length: 50,
    default: FestivalCategory.HINDU
  })
  category!: FestivalCategory | string;

  @Column({ type: "text", nullable: true })
  description?: string;

  @Column({ type: "text", nullable: true })
  significance?: string;

  @Column({ type: "varchar", length: 250, default: "இனிய திருநாள் நல்வாழ்த்துக்கள்" })
  greeting_title!: string;

  @Column({ type: "text", nullable: true })
  greeting_message?: string;

  @Column({ type: "int", default: 10 })
  default_priority!: number;

  @Column({ type: "boolean", default: true })
  is_active!: boolean;

  @OneToMany("FestivalOccurrence", "festival", { cascade: true })
  occurrences!: any[];

  @OneToOne("FestivalTheme", "festival", { cascade: true })
  theme?: any;

  @CreateDateColumn()
  created_at!: Date;

  @UpdateDateColumn()
  updated_at!: Date;
}

@Entity("festival_occurrences")
@Index("idx_occurrences_year_date", ["calendar_year", "gregorian_date"])
export class FestivalOccurrence {
  @PrimaryGeneratedColumn()
  id!: number;

  @Index()
  @Column({ type: "int" })
  festival_id!: number;

  @ManyToOne("Festival", "occurrences", { onDelete: "CASCADE" })
  @JoinColumn({ name: "festival_id" })
  festival!: Festival;

  @Index()
  @Column({ type: "int" })
  calendar_year!: number;

  @Index()
  @Column({ type: "date" })
  gregorian_date!: string; // Format: YYYY-MM-DD

  @Column({ type: "varchar", length: 150, nullable: true })
  tithi_name?: string;

  @Column({ type: "text", nullable: true })
  panchang_details?: string;

  @Column({ type: "boolean", default: false })
  is_gazetted_holiday!: boolean;

  @Column({ type: "boolean", default: false })
  is_restricted_holiday!: boolean;

  @Column({ type: "text", default: "[]" })
  regional_holiday_states!: string;

  @Column({ type: "text", default: "[\"ALL\"]" })
  applicable_states!: string;

  @Column({ type: "varchar", length: 255, default: "தமிழ்நாடு & கேரளா அரசு / பஞ்சாங்க நாட்காட்டி" })
  source_reference!: string;

  @Column({ type: "boolean", default: true })
  is_verified!: boolean;

  @Column({ type: "text", nullable: true })
  notes?: string;

  @CreateDateColumn()
  created_at!: Date;

  @UpdateDateColumn()
  updated_at!: Date;
}

@Entity("festival_themes")
export class FestivalTheme {
  @PrimaryGeneratedColumn()
  id!: number;

  @Index({ unique: true })
  @Column({ type: "int" })
  festival_id!: number;

  @OneToOne("Festival", "theme", { onDelete: "CASCADE" })
  @JoinColumn({ name: "festival_id" })
  festival!: Festival;

  @Column({ type: "varchar", length: 100, default: "default" })
  theme_name!: string;

  @Column({
    type: "varchar",
    length: 50,
    default: "tn_cultural"
  })
  animation_type!: string;

  @Column({ type: "varchar", length: 30, default: "#DC2626" })
  primary_color!: string;

  @Column({ type: "varchar", length: 30, default: "#FDE047" })
  secondary_color!: string;

  @Column({ type: "varchar", length: 30, default: "#1A0505" })
  accent_color!: string;

  @Column({ type: "text", nullable: true })
  background_gradient?: string;

  @Column({ type: "varchar", length: 100, default: "இன்றைய திருவிழா" })
  badge_text!: string;

  @Column({ type: "varchar", length: 50, default: "sparkles" })
  badge_icon!: string;

  @Column({ type: "varchar", length: 100, default: "tn_kolam" })
  illustration_preset!: string;

  @Column({ type: "text", nullable: true })
  particle_config?: string;

  @CreateDateColumn()
  created_at!: Date;

  @UpdateDateColumn()
  updated_at!: Date;
}
