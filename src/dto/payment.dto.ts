// ─────────────────────────────────────────────────────────────────────────────
// src/dto/payment.dto.ts
// ─────────────────────────────────────────────────────────────────────────────
import {
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Min,
} from "class-validator";
import { PaymentMethod, PaymentStatus } from "./order.dto";

export class CreatePaymentDto {
  @IsNumber()
  order_id!: number;

  @IsOptional()
  @IsNumber()
  user_id?: number;

  @IsOptional()
  @IsEnum(PaymentMethod)
  method?: PaymentMethod;

  @IsOptional()
  @IsEnum(PaymentMethod)
  payment_method?: PaymentMethod;

  @IsNumber()
  @Min(0.01)
  amount!: number;

  @IsOptional()
  @IsEnum(PaymentStatus)
  status?: PaymentStatus;

  @IsOptional()
  @IsString()
  transaction_id?: string;

  @IsOptional()
  @IsString()
  gateway?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class RefundPaymentDto {
  @IsOptional()
  @IsNumber()
  payment_id?: number;

  @IsOptional()
  @IsNumber()
  @Min(0.01)
  refund_amount?: number;

  @IsOptional()
  @IsString()
  reason?: string;
}