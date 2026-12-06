// ─────────────────────────────────────────────────────────────────────────────
// src/dto/products.dto.ts
// ─────────────────────────────────────────────────────────────────────────────
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";

// ─── Enums ─────────────────────────────────────────────────────────────────

export enum ProductType {
  SINGLE  = "single",
  VARIANT = "variant",
}

export enum SaleChannel {
  ONLINE  = "online",
  OFFLINE = "offline",
  BOTH    = "both",
}

export enum ProductStatus {
  ACTIVE            = "active",
  INACTIVE          = "inactive",
  DRAFT             = "Draft",
  PENDING_APPROVAL  = "Pending Approval",
  APPROVED          = "Approved",
  PUBLISHED         = "Published",
  REJECTED          = "Rejected",
}

export enum ProductApprovalStatus {
  DRAFT     = "Draft",
  PENDING   = "Pending Approval",
  APPROVED  = "Approved",
  PUBLISHED = "Published",
  REJECTED  = "Rejected",
}

// ─── Nested DTOs ───────────────────────────────────────────────────────────

export class ProductUnitConversionDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  id?: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  unit_name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  unit_symbol!: string;

  @IsNumber()
  @Min(0.000001)
  @Max(99999999.999999)
  conversion_to_base!: number;

  @IsOptional()
  @IsIn(["WEIGHT", "VOLUME", "COUNT", "LENGTH"])
  category?: string;

  @IsOptional()
  @IsBoolean()
  is_sale_unit?: boolean;

  @IsOptional()
  @IsBoolean()
  is_purchase_unit?: boolean;
}

export class ProductVariantDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  Id?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  CompanyId?: number;

  @IsOptional()
  @ValidateIf((_o, value) => value !== undefined && value !== null && String(value).trim() !== "")
  @IsString()
  @Matches(/^\d{8,14}$/, { message: "Barcode must be 8–14 digits" })
  Barcode?: string;

  @IsNumber()
  @Min(0)
  @Max(99999999.99)
  Price!: number;

  @IsInt()
  @Min(0)
  @Max(2147483647)
  Stock!: number;

  @IsInt()
  @Min(1)
  @IsNotEmpty()
  ProductAttributeId!: number;

  @IsInt()
  @Min(1)
  @IsNotEmpty()
  ProductAttributeValueId!: number;
}

export class ProductAttributeValueLinkDto {
  @IsInt()
  @Min(1)
  @IsNotEmpty()
  ProductAttributeId!: number;

  @IsInt()
  @Min(1)
  @IsNotEmpty()
  ProductAttributeValueId!: number;
}

// ─── Request DTOs ──────────────────────────────────────────────────────────

export class CreateProductDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name!: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsNumber()
  @Min(0)
  @Max(9999999999.99)
  price!: number;

  @IsOptional()
  @ValidateIf((_o, value) => value !== undefined && value !== null && String(value).trim() !== "")
  @IsString()
  @Matches(/^\d{8,14}$/, { message: "barcode must be 8–14 digits" })
  barcode?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  registration_id?: number;

  @IsInt()
  @Min(0)
  @Max(2147483647)
  stock!: number;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  base_unit?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  category?: string;

  @IsOptional()
  @IsEnum(ProductType)
  product_type?: ProductType;

  @IsOptional()
  @IsEnum(SaleChannel)
  sale_channel?: SaleChannel;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2147483647)
  stock_in_hand?: number;

  @IsOptional()
  @IsEnum(ProductStatus)
  status?: ProductStatus;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(9999999999.99)
  purchase_cost?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(9999999999.99)
  retail_price?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(9999999999.99)
  wholesale_price?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(9999999999.99)
  dealer_price?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ProductVariantDto)
  variants?: ProductVariantDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ProductAttributeValueLinkDto)
  attribute_values?: ProductAttributeValueLinkDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ProductUnitConversionDto)
  unit_conversions?: ProductUnitConversionDto[];

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2147483647)
  low_stock_threshold?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2147483647)
  critical_stock_threshold?: number;

  @IsOptional()
  user_id?: any;

  @IsOptional()
  company_id?: any;

  @IsOptional()
  branch_id?: any;

  @IsOptional()
  registrationId?: any;

  @IsOptional()
  image?: any;

  @IsOptional()
  images?: any;

  @IsOptional()
  video?: any;

  @IsOptional()
  existing_image?: any;

  @IsOptional()
  existing_images?: any;

  @IsOptional()
  existing_video?: any;

  @IsOptional()
  @IsString()
  manufacture_date?: string;

  @IsOptional()
  @IsString()
  expiry_date?: string;
}

export class UpdateProductDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(9999999999.99)
  price?: number;

  @IsOptional()
  @ValidateIf((_o, value) => value !== undefined && value !== null && String(value).trim() !== "")
  @IsString()
  @Matches(/^\d{8,14}$/, { message: "barcode must be 8–14 digits" })
  barcode?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2147483647)
  stock?: number;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  base_unit?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  category?: string;

  @IsOptional()
  @IsEnum(ProductType)
  product_type?: ProductType;

  @IsOptional()
  @IsEnum(SaleChannel)
  sale_channel?: SaleChannel;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2147483647)
  stock_in_hand?: number;

  @IsOptional()
  @IsEnum(ProductStatus)
  status?: ProductStatus;

  @IsOptional()
  @IsEnum(ProductApprovalStatus)
  approval_status?: ProductApprovalStatus;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(9999999999.99)
  purchase_cost?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(9999999999.99)
  retail_price?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(9999999999.99)
  wholesale_price?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(9999999999.99)
  dealer_price?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ProductVariantDto)
  variants?: ProductVariantDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ProductAttributeValueLinkDto)
  attribute_values?: ProductAttributeValueLinkDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ProductUnitConversionDto)
  unit_conversions?: ProductUnitConversionDto[];

  /** JSON-stringified array of existing gallery image paths to retain */
  @IsOptional()
  existing_images?: any;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2147483647)
  low_stock_threshold?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2147483647)
  critical_stock_threshold?: number;

  @IsOptional()
  user_id?: any;

  @IsOptional()
  company_id?: any;

  @IsOptional()
  branch_id?: any;

  @IsOptional()
  @IsInt()
  @Min(1)
  registration_id?: number;

  @IsOptional()
  registrationId?: any;

  @IsOptional()
  image?: any;

  @IsOptional()
  images?: any;

  @IsOptional()
  video?: any;

  @IsOptional()
  existing_image?: any;

  @IsOptional()
  existing_video?: any;

  @IsOptional()
  @IsString()
  manufacture_date?: string;

  @IsOptional()
  @IsString()
  expiry_date?: string;
}

export class ScanProductDto {
  @IsOptional()
  @IsString()
  code?: string; // barcode or QR value

  @IsOptional()
  @IsString()
  barcode?: string;
}

export class AddToCartDto {
  @IsNumber()
  product_id!: number;

  @IsNumber()
  @Min(1)
  quantity!: number;
}

export class UpdateCartDto {
  @IsNumber()
  @Min(0)
  quantity!: number;
}
