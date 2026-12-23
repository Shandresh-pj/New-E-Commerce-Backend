import {
  Request,
  Response,
  NextFunction,
} from "express";
import { plainToInstance } from "class-transformer";
import { validate as classValidate, ValidationError } from "class-validator";
import jwt from "jsonwebtoken";
import { In } from "typeorm";

import {
  Controller,
  Post,
  Get,
  Delete,
  Middleware,
  Swagger,
} from "../decorators";
import { Put } from "../decorators/put";

import dataSource from "../config/database";
import { uploadProductMedia } from "../utils/upload";
import { buildPublicMediaUrl } from "../config/storage";
import { Product } from "../entities/products";
import { ProductUnitConversion, UnitCategory } from "../entities/unit.entity";
import { ProductApproval, ApprovalStatus, ApprovalActionType } from "../entities/productApproval";
import { ProductVariant } from "../entities/productVariant";
import {
  ProductAttribute,
  ProductAttributeValue,
  ProductAttributeValueProduct,
} from "../entities/productAttribute";
import { User } from "../entities/user";
import { ApiError } from "../exceptions/ApiError";
import { applyPagination, paginationResponse } from "../utils/controllerFunctions";
import {
  CreateProductDto,
  UpdateProductDto,
  ProductVariantDto,
  ProductAttributeValueLinkDto,
  ProductApprovalStatus,
  ProductType,
  ProductStatus,
  SaleChannel,
} from "../dto";
import { io } from "../socket/socket";
import { Notification } from "../entities/notification";
import { UserType } from "../utils/Role-Access";
import { GlobalNotificationService } from "../services/global-notification.service";
import {
  isBlankOrNullishToken,
  isExplicitNullOrEmpty,
  isUnsetToken,
  normalizeEnumValue,
  normalizeProductDate,
  normalizeUnitCategory,
  parseBooleanFlag,
  parseCsvRecords,
  parsePositiveIntId,
} from "../utils/productNormalizer";

const PRODUCT_RELATIONS = {
  creator: true,
  couponProducts: true,
  unitConversions: true,
  variants: {
    ProductAttribute: true,
    ProductAttributeValue: true,
  },
  attributeValueLinks: {
    ProductAttributeValue: {
      ProductAttribute: true,
    },
  },
};

const PRODUCT_NUMERIC_KEYS = [
  "price",
  "stock",
  "stock_in_hand",
  "registration_id",
  "low_stock_threshold",
  "critical_stock_threshold",
  "purchase_cost",
  "retail_price",
  "wholesale_price",
  "dealer_price",
  "user_id",
  "company_id",
  "branch_id",
];

const OPTIONAL_STRING_FIELDS = [
  "description",
  "barcode",
  "category",
  "base_unit",
  "manufacture_date",
  "expiry_date",
];

const NULLABLE_PRODUCT_FIELDS = [
  "description",
  "barcode",
  "category",
  "manufacture_date",
  "expiry_date",
  "purchase_cost",
  "retail_price",
  "wholesale_price",
  "dealer_price",
];

const PRODUCT_TYPES = Object.values(ProductType);
const PRODUCT_STATUSES = Object.values(ProductStatus);
const SALE_CHANNELS = Object.values(SaleChannel);
const PRODUCT_APPROVAL_STATUSES = Object.values(ProductApprovalStatus);
const UNIT_CATEGORIES = Object.values(UnitCategory);

const ADMIN_SCAN_USER_TYPES = new Set<string>([
  UserType.SUPER_ADMIN,
  UserType.ADMIN,
  UserType.BRANCH_MANAGER,
  UserType.SHOPKEEPER,
  UserType.BRANCH,
  UserType.EMPLOYEE,
]);

const emitSocketEvent = (event: string, payload: any): void => {
  if (io) {
    io.emit(event, payload);
  }
};

const safeRollback = async (qr: any): Promise<void> => {
  try {
    if (qr?.isTransactionActive) {
      await qr.rollbackTransaction();
    }
  } catch (rollbackErr) {
    console.error("[DB] Transaction rollback failed:", rollbackErr);
  }
};

const isPrivilegedViewer = (req: Request): boolean => {
  const auth = req.headers.authorization;
  const jwtSecret = process.env.JWT_SECRET;
  if (!auth || !auth.startsWith("Bearer ") || !jwtSecret) return false;

  try {
    const token = auth.split(" ")[1];
    const decoded: any = jwt.verify(token, jwtSecret, { algorithms: ["HS256"] });
    if (!decoded || typeof decoded !== "object") return false;
    const userType = decoded.userType || decoded.user_type;
    return decoded.isSuperAdmin === true || ADMIN_SCAN_USER_TYPES.has(userType);
  } catch {
    return false;
  }
};

const isAdminUser = (user: any): boolean =>
  Boolean(
    user?.isSuperAdmin ||
      user?.userType === UserType.SUPER_ADMIN ||
      user?.userType === UserType.ADMIN
  );

/**
 * Coerce string values (multipart/form-data fields arrive as strings)
 * to numbers for the given keys, preserving non-numeric strings so DTO
 * validation catches invalid inputs cleanly with 422 instead of silently
 * dropping them.
 */
const coerceNumbers = (
  data: Record<string, any>,
  keys: string[]
): Record<string, any> => {
  const copy = { ...data };
  keys.forEach((key) => {
    const val = copy[key];
    if (isBlankOrNullishToken(val)) {
      copy[key] = undefined;
      return;
    }
    const str = String(val).trim();
    const num = Number(str);
    if (!Number.isNaN(num) && Number.isFinite(num)) {
      copy[key] = num;
    }
  });
  return copy;
};

/**
 * Normalize request body fields for DTO validation and DB persistence.
 * Tracks which nullable fields were explicitly cleared ("" / null / "null")
 * so PUT updates can clear them without breaking partial updates.
 */
const normalizeProductRequestBody = (
  rawBody: Record<string, any>
): {
  body: Record<string, any>;
  clearedFields: Set<string>;
  dateErrors: Record<string, string[]>;
} => {
  const clearedFields = new Set<string>();
  const dateErrors: Record<string, string[]> = {};

  NULLABLE_PRODUCT_FIELDS.forEach((field) => {
    if (
      Object.prototype.hasOwnProperty.call(rawBody, field) &&
      isExplicitNullOrEmpty(rawBody[field])
    ) {
      clearedFields.add(field);
    }
  });

  const resolvedInput: Record<string, any> = { ...rawBody };

  if (
    isBlankOrNullishToken(resolvedInput.registration_id) &&
    !isBlankOrNullishToken(resolvedInput.registrationId)
  ) {
    resolvedInput.registration_id = resolvedInput.registrationId;
  }

  // Allow numeric barcodes sent in JSON payloads
  if (typeof resolvedInput.barcode === "number") {
    resolvedInput.barcode = String(resolvedInput.barcode);
  }

  const body = coerceNumbers(resolvedInput, PRODUCT_NUMERIC_KEYS);

  if (typeof body.name === "string") {
    body.name = body.name.trim();
  }

  OPTIONAL_STRING_FIELDS.forEach((key) => {
    const val = body[key];
    if (isBlankOrNullishToken(val)) {
      body[key] = undefined;
    } else if (typeof val === "string") {
      body[key] = val.trim();
    }
  });

  if (body.product_type !== undefined) {
    body.product_type = normalizeEnumValue(body.product_type, PRODUCT_TYPES);
  }
  if (body.sale_channel !== undefined) {
    body.sale_channel = normalizeEnumValue(body.sale_channel, SALE_CHANNELS);
  }
  if (body.status !== undefined) {
    body.status = normalizeEnumValue(body.status, PRODUCT_STATUSES);
  }
  if (body.approval_status !== undefined) {
    body.approval_status = normalizeEnumValue(
      body.approval_status,
      PRODUCT_APPROVAL_STATUSES
    );
  }

  (["manufacture_date", "expiry_date"] as const).forEach((dateField) => {
    if (Object.prototype.hasOwnProperty.call(rawBody, dateField)) {
      try {
        const normalized = normalizeProductDate(rawBody[dateField], dateField);
        body[dateField] = normalized === null ? undefined : normalized;
      } catch (err: any) {
        if (err instanceof ApiError && err.errors) {
          Object.assign(dateErrors, err.errors);
        } else {
          dateErrors[dateField] = [`Invalid ${dateField}`];
        }
      }
    }
  });

  return { body, clearedFields, dateErrors };
};

const isArrayFieldProvided = (raw: any): boolean =>
  !isBlankOrNullishToken(raw);

/**
 * Parse a repeatable-rows field (`variants`, `attribute_values`, `unit_conversions`),
 * which may arrive as a real array (JSON body), indexed multipart object (`{"0": ...}`),
 * or JSON string (multipart/form-data).
 */
const parseJsonArrayField = (raw: any, fieldName: string): any[] => {
  if (isBlankOrNullishToken(raw)) return [];

  if (Array.isArray(raw)) return raw;

  if (raw && typeof raw === "object") {
    const keys = Object.keys(raw);
    if (keys.length > 0 && keys.every((k) => /^\d+$/.test(k))) {
      return keys
        .sort((a, b) => Number(a) - Number(b))
        .map((k) => raw[k]);
    }
    throw new ApiError(422, `${fieldName} must be an array`);
  }

  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        throw new ApiError(422, `${fieldName} must be a JSON array`);
      }
      return parsed;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      throw new ApiError(422, `Invalid JSON in ${fieldName} field`);
    }
  }

  throw new ApiError(422, `${fieldName} must be an array`);
};

const stripReadOnlyKeys = (
  obj: Record<string, any>,
  readOnlyKeys: string[]
): Record<string, any> => {
  const copy = { ...obj };
  readOnlyKeys.forEach((k) => delete copy[k]);
  return copy;
};

/**
 * Normalize incoming variant payloads, stripping read-only relation/timestamp
 * keys from GET round-trips and handling blank Id/CompanyId/Barcode values.
 */
const normalizeVariantPayloads = (variants: any[]): any[] =>
  variants.map((v) => {
    const rawObj = v && typeof v === "object" ? v : {};
    const clearBarcode = isExplicitNullOrEmpty(rawObj.Barcode);
    const cleaned = stripReadOnlyKeys(rawObj, [
      "ProductId",
      "CreatedAt",
      "UpdatedAt",
      "ProductAttribute",
      "ProductAttributeValue",
      "AttributeName",
      "AttributeValue",
    ]);

    if (isBlankOrNullishToken(cleaned.Id)) cleaned.Id = undefined;
    if (isBlankOrNullishToken(cleaned.CompanyId)) cleaned.CompanyId = undefined;

    if (typeof cleaned.Barcode === "number") {
      cleaned.Barcode = String(cleaned.Barcode);
    }
    if (isBlankOrNullishToken(cleaned.Barcode)) {
      cleaned.Barcode = undefined;
    } else if (typeof cleaned.Barcode === "string") {
      cleaned.Barcode = cleaned.Barcode.trim();
    }

    const coerced = coerceNumbers(cleaned, [
      "Id",
      "CompanyId",
      "Price",
      "Stock",
      "ProductAttributeId",
      "ProductAttributeValueId",
    ]);

    Object.defineProperty(coerced, "_clearBarcode", {
      value: clearBarcode,
      enumerable: false,
    });

    return coerced;
  });

const normalizeAttributeValuePayloads = (items: any[]): any[] =>
  items.map((item) => {
    const rawObj = item && typeof item === "object" ? item : {};
    const cleaned = stripReadOnlyKeys(rawObj, [
      "Id",
      "ProductId",
      "AttributeName",
      "AttributeValue",
    ]);
    return coerceNumbers(cleaned, [
      "ProductAttributeId",
      "ProductAttributeValueId",
    ]);
  });

const normalizeUnitConversionPayloads = (items: any[]): any[] =>
  items.map((uc) => {
    const rawObj = uc && typeof uc === "object" ? uc : {};
    const cleaned = stripReadOnlyKeys(rawObj, [
      "product_id",
      "product",
      "created_at",
      "updated_at",
    ]);
    if (isBlankOrNullishToken(cleaned.id)) cleaned.id = undefined;
    if (typeof cleaned.unit_name === "string") {
      cleaned.unit_name = cleaned.unit_name.trim();
    }
    if (typeof cleaned.unit_symbol === "string") {
      cleaned.unit_symbol = cleaned.unit_symbol.trim();
    }
    if (!cleaned.unit_symbol && cleaned.unit_name) {
      cleaned.unit_symbol = cleaned.unit_name;
    }
    cleaned.category = normalizeUnitCategory(cleaned.category);
    cleaned.is_sale_unit = parseBooleanFlag(cleaned.is_sale_unit, true);
    cleaned.is_purchase_unit = parseBooleanFlag(cleaned.is_purchase_unit, true);

    return coerceNumbers(cleaned, ["id", "conversion_to_base"]);
  });

const collectValidationErrors = (
  errors: ValidationError[],
  prefix: string = "",
  acc: Record<string, string[]> = {}
): Record<string, string[]> => {
  for (const error of errors) {
    const isArrayIndex = /^\d+$/.test(error.property);
    const path = isArrayIndex
      ? `${prefix}[${error.property}]`
      : prefix
      ? `${prefix}.${error.property}`
      : error.property;

    if (error.constraints) {
      acc[path] = Object.values(error.constraints);
    }

    if (error.children && error.children.length > 0) {
      collectValidationErrors(error.children, path, acc);
    }
  }
  return acc;
};

/**
 * Validate a plain object against a DTO class, recursively collecting
 * flat and nested `{ field: messages[] }` errors.
 */
const validateAgainstDto = async (
  dtoClass: new () => object,
  plain: Record<string, any>
): Promise<Record<string, string[]>> => {
  const dto = plainToInstance(dtoClass, plain);

  const errors = await classValidate(dto, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });

  return collectValidationErrors(errors);
};

const validateVariantPayloads = async (
  variants: any[]
): Promise<Record<string, string[]>> => {
  const allErrors: Record<string, string[]> = {};

  for (let i = 0; i < variants.length; i++) {
    const errors = await validateAgainstDto(ProductVariantDto, variants[i]);
    Object.entries(errors).forEach(([field, messages]) => {
      allErrors[`variants[${i}].${field}`] = messages;
    });
  }

  return allErrors;
};

const validateAttributeValuePayloads = async (
  items: any[]
): Promise<Record<string, string[]>> => {
  const allErrors: Record<string, string[]> = {};

  for (let i = 0; i < items.length; i++) {
    const errors = await validateAgainstDto(ProductAttributeValueLinkDto, items[i]);
    Object.entries(errors).forEach(([field, messages]) => {
      allErrors[`attribute_values[${i}].${field}`] = messages;
    });
  }

  return allErrors;
};

/**
 * Confirm every referenced ProductAttributeId / ProductAttributeValueId
 * pair actually exists and belongs together.
 */
const validateAttributeReferencePairs = async (
  manager: any,
  items: any[],
  label: string
): Promise<Record<string, string[]>> => {
  const errors: Record<string, string[]> = {};
  if (!items || items.length === 0) return errors;

  const attributeRepo = manager.getRepository(ProductAttribute);
  const valueRepo = manager.getRepository(ProductAttributeValue);

  const attrIds = [...new Set(items.map((i) => i.ProductAttributeId).filter(Boolean))];
  const valIds = [...new Set(items.map((i) => i.ProductAttributeValueId).filter(Boolean))];

  const foundAttributes = attrIds.length > 0
    ? await attributeRepo.find({ where: { Id: In(attrIds) } })
    : [];
  const foundValues = valIds.length > 0
    ? await valueRepo.find({ where: { Id: In(valIds) } })
    : [];

  const attrSet = new Set(foundAttributes.map((a: any) => a.Id));
  const valMap = new Map<number, number>(
    foundValues.map((v: any) => [v.Id, v.ProductAttributeId])
  );

  for (let i = 0; i < items.length; i++) {
    const item = items[i];

    if (!attrSet.has(item.ProductAttributeId)) {
      errors[`${label}[${i}].ProductAttributeId`] = [
        "ProductAttribute not found",
      ];
      continue;
    }

    const parentAttrId = valMap.get(item.ProductAttributeValueId);
    if (!parentAttrId || parentAttrId !== item.ProductAttributeId) {
      errors[`${label}[${i}].ProductAttributeValueId`] = [
        "ProductAttributeValue not found for the given ProductAttributeId",
      ];
    }
  }

  return errors;
};

const checkBarcodeUniqueness = async (
  manager: any,
  barcode: string | undefined | null,
  excludeProductId?: number,
  excludeVariantId?: number
): Promise<boolean> => {
  if (!barcode || !String(barcode).trim()) return true;
  const bc = String(barcode).trim();

  const productRepo = manager.getRepository(Product);
  const qbProd = productRepo
    .createQueryBuilder("p")
    .where("p.barcode = :bc", { bc })
    .andWhere("p.is_deleted = :isDeleted", { isDeleted: false });

  if (excludeProductId) {
    qbProd.andWhere("p.id != :id", { id: excludeProductId });
  }
  const prodExists = await qbProd.getOne();
  if (prodExists) return false;

  const variantRepo = manager.getRepository(ProductVariant);
  const qbVar = variantRepo
    .createQueryBuilder("v")
    .innerJoin("v.Product", "p", "p.is_deleted = :isDeleted", { isDeleted: false })
    .where("v.Barcode = :bc", { bc });

  if (excludeVariantId) {
    qbVar.andWhere("v.Id != :id", { id: excludeVariantId });
  }
  const varExists = await qbVar.getOne();
  if (varExists) return false;

  return true;
};

const validateVariantReferences = async (
  manager: any,
  variants: any[],
  productId?: number,
  productBarcode?: string | null
): Promise<Record<string, string[]>> => {
  const errors = await validateAttributeReferencePairs(manager, variants, "variants");
  const seenPairs = new Set<string>();
  const seenBarcodes = new Set<string>();

  let ownedVariantIds = new Set<number>();
  if (productId) {
    const existingOwned = await manager
      .getRepository(ProductVariant)
      .find({ where: { ProductId: productId }, select: { Id: true } });
    ownedVariantIds = new Set(existingOwned.map((ev: any) => ev.Id));
  }

  const trimmedProductBarcode = productBarcode ? String(productBarcode).trim() : null;

  for (let i = 0; i < variants.length; i++) {
    const v = variants[i];
    const pairKey = `${v.ProductAttributeId}_${v.ProductAttributeValueId}`;
    if (seenPairs.has(pairKey)) {
      errors[`variants[${i}]`] = (errors[`variants[${i}]`] || []).concat([
        "Duplicate attribute/value combination in variants list",
      ]);
    }
    seenPairs.add(pairKey);

    if (v.Barcode && String(v.Barcode).trim()) {
      const bc = String(v.Barcode).trim();
      if (trimmedProductBarcode && bc === trimmedProductBarcode) {
        errors[`variants[${i}].Barcode`] = (errors[`variants[${i}].Barcode`] || []).concat([
          `Barcode '${bc}' cannot be identical to the main product barcode`,
        ]);
      } else if (seenBarcodes.has(bc)) {
        errors[`variants[${i}].Barcode`] = (errors[`variants[${i}].Barcode`] || []).concat([
          `Duplicate barcode '${bc}' inside request body`,
        ]);
      } else {
        seenBarcodes.add(bc);
        const excludeVarId = v.Id && ownedVariantIds.has(v.Id) ? v.Id : undefined;
        const isUnique = await checkBarcodeUniqueness(manager, bc, productId, excludeVarId);
        if (!isUnique) {
          errors[`variants[${i}].Barcode`] = (errors[`variants[${i}].Barcode`] || []).concat([
            `Barcode '${bc}' is already used by another product or variant`,
          ]);
        }
      }
    }
  }

  return errors;
};

const validateAttributeValueReferences = (manager: any, items: any[]) =>
  validateAttributeReferencePairs(manager, items, "attribute_values");

const validateUserReference = async (manager: any, userId: number): Promise<void> => {
  const userExists = await manager.getRepository(User).findOne({
    where: { id: userId },
    select: { id: true },
  });
  if (!userExists) {
    throw new ApiError(400, `User with registration_id '${userId}' does not exist`);
  }
};

const deduplicateAttributeLinks = (items: any[]): any[] => {
  const seen = new Set<number>();
  return items.filter((item) => {
    const valId = Number(item.ProductAttributeValueId);
    if (!valId || seen.has(valId)) return false;
    seen.add(valId);
    return true;
  });
};

const extractUploadedFiles = (req: Request) => {
  const files = req as any;

  const image = files.files?.image?.[0]
    ? buildPublicMediaUrl(`/uploads/images/${files.files.image[0].filename}`)
    : undefined;

  const video = files.files?.video?.[0]
    ? buildPublicMediaUrl(`/uploads/videos/${files.files.video[0].filename}`)
    : undefined;

  const images = files.files?.images?.length
    ? files.files.images.map((f: any) => buildPublicMediaUrl(`/uploads/images/${f.filename}`))
    : undefined;

  return { image, video, images };
};

const HIDDEN_RESPONSE_FIELDS = ["qr_code"];
const SENSITIVE_CREATOR_FIELDS = [
  "password",
  "refreshToken",
  "resetPasswordToken",
  "resetPasswordExpires",
  "verificationToken",
  "verificationTokenExpires",
  "mustChangePassword",
];

const buildSimpleAttributeList = (
  links: any[] | undefined,
  productId?: number
): any[] =>
  (links || []).map((link) => ({
    Id: link.Id,
    ProductId: productId,
    ProductAttributeId: link.ProductAttributeValue?.ProductAttributeId,
    ProductAttributeValueId: link.ProductAttributeValueId,
    AttributeName: link.ProductAttributeValue?.ProductAttribute?.Name || "",
    AttributeValue: link.ProductAttributeValue?.Name || "",
  }));

const sanitizeProduct = (product: any): any => {
  if (!product) return product;
  const { attributeValueLinks, ...rest } = product;
  HIDDEN_RESPONSE_FIELDS.forEach((key) => delete rest[key]);

  if (rest.creator && typeof rest.creator === "object") {
    const safeCreator = { ...rest.creator };
    SENSITIVE_CREATOR_FIELDS.forEach((key) => delete safeCreator[key]);
    rest.creator = safeCreator;
  }

  if (rest.product_type === "single") {
    rest.Attributes = buildSimpleAttributeList(attributeValueLinks, product.id);
    delete rest.variants;
  } else if (rest.product_type === "variant") {
    rest.Attributes = buildSimpleAttributeList(attributeValueLinks, product.id);
  }

  return rest;
};

const sanitizeProducts = (products: any[]): any[] =>
  products.map((p) => sanitizeProduct(p));

const parseExistingImages = (raw: any): string[] => {
  if (Array.isArray(raw)) {
    return raw.filter((v) => typeof v === "string" && v.trim() !== "");
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (isBlankOrNullishToken(trimmed)) return [];
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        return Array.isArray(parsed)
          ? parsed.filter((v) => typeof v === "string" && v.trim() !== "")
          : [];
      } catch {
        return [];
      }
    }
    return [trimmed];
  }
  return [];
};

@Controller("/products")
export class ProductController {

  // ================= CREATE =================
  @Post("/create")
  @Middleware([
    uploadProductMedia.upload.fields([
      { name: "image", maxCount: 1 },
      { name: "images", maxCount: 10 },
      { name: "video", maxCount: 1 },
    ]),
    uploadProductMedia.compressor,
  ])
  @Swagger("Create Product", "Create product with images, video and variants")
  async create(req: Request, res: Response, next: NextFunction) {
    const qr = dataSource.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();

    try {
      const rawBody = req.body || {};

      const variantsInput = normalizeVariantPayloads(
        parseJsonArrayField(rawBody.variants, "variants")
      );
      const attributeValuesInput = normalizeAttributeValuePayloads(
        parseJsonArrayField(rawBody.attribute_values, "attribute_values")
      );
      const unitConversionsInput = normalizeUnitConversionPayloads(
        parseJsonArrayField(rawBody.unit_conversions, "unit_conversions")
      );

      const { body, dateErrors } = normalizeProductRequestBody(rawBody);

      const dtoErrors = await validateAgainstDto(CreateProductDto, {
        ...body,
        variants: undefined,
        attribute_values: undefined,
        unit_conversions: unitConversionsInput.length > 0 ? unitConversionsInput : undefined,
      });

      const variantShapeErrors = await validateVariantPayloads(variantsInput);
      const attributeValueShapeErrors = await validateAttributeValuePayloads(
        attributeValuesInput
      );

      const combinedErrors = {
        ...dtoErrors,
        ...dateErrors,
        ...variantShapeErrors,
        ...attributeValueShapeErrors,
      };

      if (Object.keys(combinedErrors).length > 0) {
        throw new ApiError(422, "Validation Failed", combinedErrors);
      }

      if (variantsInput.length > 0) {
        const refErrors = await validateVariantReferences(
          qr.manager,
          variantsInput,
          undefined,
          body.barcode
        );

        if (Object.keys(refErrors).length > 0) {
          throw new ApiError(400, "Invalid variant references", refErrors);
        }
      }

      if (attributeValuesInput.length > 0) {
        const refErrors = await validateAttributeValueReferences(
          qr.manager,
          attributeValuesInput
        );

        if (Object.keys(refErrors).length > 0) {
          throw new ApiError(400, "Invalid attribute value references", refErrors);
        }
      }

      const repo = qr.manager.getRepository(Product);

      const {
        name,
        description,
        price,
        purchase_cost,
        retail_price,
        wholesale_price,
        dealer_price,
        barcode,
        stock,
        base_unit,
        category,
        registration_id,
        product_type,
        sale_channel,
        stock_in_hand,
        status,
        low_stock_threshold,
        critical_stock_threshold,
        manufacture_date,
        expiry_date,
      } = body;

      if (name) {
        const existingProd = await repo.findOne({
          where: { name: name.trim(), is_deleted: false },
        });
        if (existingProd) {
          throw new ApiError(400, `A product with the name '${name.trim()}' already exists.`);
        }
      }

      if (barcode) {
        const bcUnique = await checkBarcodeUniqueness(qr.manager, barcode);
        if (!bcUnique) {
          throw new ApiError(400, `Barcode '${barcode}' is already in use by another product or variant`);
        }
      }

      const { image, video, images } = extractUploadedFiles(req);

      const user = (req as any).user;
      const effectiveRegId = registration_id ?? user?.userId;
      if (!effectiveRegId) {
        throw new ApiError(400, "registration_id is required");
      }
      await validateUserReference(qr.manager, Number(effectiveRegId));

      if (!isAdminUser(user)) {
        const approvalRepo = qr.manager.getRepository(ProductApproval);

        const newValues = {
          name,
          description: description ?? null,
          price,
          purchase_cost: purchase_cost !== undefined ? Number(purchase_cost) : null,
          retail_price: retail_price !== undefined ? Number(retail_price) : null,
          wholesale_price: wholesale_price !== undefined ? Number(wholesale_price) : null,
          dealer_price: dealer_price !== undefined ? Number(dealer_price) : null,
          stock,
          base_unit: base_unit || "Piece",
          barcode: barcode ?? null,
          category: category ?? null,
          registration_id: effectiveRegId,
          product_type: product_type || ProductType.SINGLE,
          sale_channel: sale_channel || SaleChannel.BOTH,
          stock_in_hand: stock_in_hand !== undefined ? Number(stock_in_hand) : stock,
          status: status || ProductStatus.ACTIVE,
          low_stock_threshold: low_stock_threshold !== undefined ? Number(low_stock_threshold) : 5,
          critical_stock_threshold: critical_stock_threshold !== undefined ? Number(critical_stock_threshold) : 2,
          manufacture_date: manufacture_date ?? null,
          expiry_date: expiry_date ?? null,
          image: image ?? images?.[0] ?? null,
          images: images ?? [],
          video: video ?? null,
          variants: variantsInput,
          attribute_values: attributeValuesInput,
          unit_conversions: unitConversionsInput,
        };

        const audit = {
          action: "CREATE",
          user: user.email || user.username || `User ${user.userId}`,
          timestamp: new Date(),
          ip: (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() ?? req.ip,
          device: req.headers["user-agent"] as string,
          comment: "Initial creation submission",
        };

        const approvalRequest = approvalRepo.create({
          branch_id: user.branchId || null,
          company_id: user.companyId || null,
          requested_by: user.email || user.username || `User ${user.userId}`,
          requested_by_id: user.userId,
          requested_date: new Date(),
          status: ApprovalStatus.PENDING,
          action_type: ApprovalActionType.CREATE,
          new_values: newValues,
          audit_history: [audit],
        });

        await approvalRepo.save(approvalRequest);
        await qr.commitTransaction();

        try {
          const notificationRepo = dataSource.getRepository(Notification);
          const notification = notificationRepo.create({
            message: `New product "${name}" requires approval.`,
            type: "APPROVAL_REQUEST",
          });
          await notificationRepo.save(notification);
          emitSocketEvent("new-notification", notification);
        } catch (notifErr) {
          console.error("Failed to create notification on product create:", notifErr);
        }

        emitSocketEvent("approval-created", approvalRequest);

        return res.status(201).json({
          success: true,
          message: "Product creation request submitted for approval",
          data: approvalRequest,
        });
      }

      const product = repo.create({
        name,
        description: description ?? null,
        price,
        purchase_cost: purchase_cost !== undefined ? Number(purchase_cost) : null,
        retail_price: retail_price !== undefined ? Number(retail_price) : null,
        wholesale_price: wholesale_price !== undefined ? Number(wholesale_price) : null,
        dealer_price: dealer_price !== undefined ? Number(dealer_price) : null,
        stock,
        base_unit: base_unit || "Piece",
        barcode: barcode ?? null,
        category: category ?? null,
        registration_id: Number(effectiveRegId),
        product_type: product_type || ProductType.SINGLE,
        sale_channel: sale_channel || SaleChannel.BOTH,
        stock_in_hand: stock_in_hand !== undefined ? Number(stock_in_hand) : stock,
        status: status || ProductStatus.ACTIVE,
        approval_status: ProductApprovalStatus.PUBLISHED,
        low_stock_threshold: low_stock_threshold !== undefined ? Number(low_stock_threshold) : 5,
        critical_stock_threshold: critical_stock_threshold !== undefined ? Number(critical_stock_threshold) : 2,
        manufacture_date: manufacture_date ?? null,
        expiry_date: expiry_date ?? null,
        image: image ?? images?.[0] ?? null,
        images: images ?? [],
        video: video ?? null,
      });

      await repo.save(product);

      let savedVariants: ProductVariant[] = [];
      if (variantsInput.length > 0) {
        const variantRepo = qr.manager.getRepository(ProductVariant);
        const variantEntities = variantsInput.map((v) =>
          variantRepo.create({
            CompanyId: v.CompanyId ?? 0,
            ProductId: product.id,
            Barcode: v.Barcode ?? null,
            Price: v.Price,
            Stock: v.Stock,
            ProductAttributeId: v.ProductAttributeId,
            ProductAttributeValueId: v.ProductAttributeValueId,
          })
        );
        savedVariants = await variantRepo.save(variantEntities);
      }

      let savedAttributeValues: any[] = [];
      const uniqueLinks = deduplicateAttributeLinks(attributeValuesInput);
      if (uniqueLinks.length > 0) {
        const linkRepo = qr.manager.getRepository(ProductAttributeValueProduct);
        const linkEntities = uniqueLinks.map((item) =>
          linkRepo.create({
            ProductId: product.id,
            ProductAttributeValueId: item.ProductAttributeValueId,
          })
        );
        const savedLinks = await linkRepo.save(linkEntities);
        savedAttributeValues = savedLinks.map((link, i) => ({
          Id: link.Id,
          ProductAttributeId: uniqueLinks[i].ProductAttributeId,
          ProductAttributeValueId: link.ProductAttributeValueId,
        }));
      }

      let savedUnitConversions: ProductUnitConversion[] = [];
      if (unitConversionsInput.length > 0) {
        const ucRepo = qr.manager.getRepository(ProductUnitConversion);
        const ucEntities = unitConversionsInput.map((uc) =>
          ucRepo.create({
            product_id: product.id,
            category: (uc.category || UnitCategory.COUNT) as UnitCategory,
            unit_name: uc.unit_name,
            unit_symbol: uc.unit_symbol || uc.unit_name,
            conversion_to_base: Number(uc.conversion_to_base) || 1.0,
            is_sale_unit: uc.is_sale_unit !== false,
            is_purchase_unit: uc.is_purchase_unit !== false,
          })
        );
        savedUnitConversions = await ucRepo.save(ucEntities);
      }

      const fullProduct = await repo.findOne({
        where: { id: product.id },
        relations: PRODUCT_RELATIONS,
      });

      await qr.commitTransaction();

      const sanitized = sanitizeProduct(fullProduct || product);
      const createdProductData: any = {
        ...sanitized,
        attribute_values: savedAttributeValues,
        unit_conversions: savedUnitConversions,
        unitConversions: sanitized.unitConversions ?? savedUnitConversions,
      };
      if (product.product_type !== ProductType.SINGLE) {
        createdProductData.variants = sanitized.variants ?? savedVariants;
      }

      emitSocketEvent("product-created", createdProductData);

      await GlobalNotificationService.sendNotification(
        `Product "${product.name}" was added successfully.`,
        "PRODUCT_ADDED",
        { product_id: product.id }
      );

      return res.status(201).json({
        success: true,
        message: "Product created",
        data: createdProductData,
      });
    } catch (err) {
      await safeRollback(qr);
      next(err);
    } finally {
      await qr.release();
    }
  }

  // ================= SCAN BARCODE / QR =================
  @Post("/scan")
  @Middleware([])
  @Swagger("Scan Product", "Scan barcode or QR to verify product")
  async scan(req: Request, res: Response, next: NextFunction) {
    try {
      const rawCode = String(
        req.body?.barcode ||
          req.body?.code ||
          req.query?.barcode ||
          req.query?.code ||
          ""
      ).trim();

      if (!rawCode) {
        return res.status(400).json({
          success: false,
          verified: false,
          message: "Barcode or code parameter is required",
        });
      }

      const repo = dataSource.getRepository(Product);

      let product = await repo
        .createQueryBuilder("product")
        .where("product.is_deleted = :isDeleted", { isDeleted: false })
        .andWhere("LOWER(product.barcode) = LOWER(:code)", { code: rawCode })
        .getOne();

      if (!product) {
        const variant = await dataSource
          .getRepository(ProductVariant)
          .createQueryBuilder("variant")
          .innerJoin("variant.Product", "product", "product.is_deleted = :isDeleted", {
            isDeleted: false,
          })
          .where("LOWER(variant.Barcode) = LOWER(:code)", { code: rawCode })
          .getOne();

        if (variant) {
          product = await repo.findOne({
            where: { id: variant.ProductId, is_deleted: false },
          });
        }
      }

      if (!product) {
        return res.status(404).json({
          success: false,
          verified: false,
          message: `No product found matching barcode "${rawCode}"`,
        });
      }

      const fullProduct = await repo.findOne({
        where: { id: product.id, is_deleted: false },
        relations: PRODUCT_RELATIONS,
      });

      const showAll = isPrivilegedViewer(req);

      if (!fullProduct || (!showAll && fullProduct.status !== ProductStatus.ACTIVE)) {
        return res.status(404).json({
          success: false,
          verified: false,
          message: "Product not found or inactive",
        });
      }

      return res.json({
        success: true,
        verified: true,
        message: "Product verified successfully",
        data: sanitizeProduct(fullProduct),
      });
    } catch (err) {
      next(err);
    }
  }

  // ================= GET ALL =================
  @Get("/")
  async getAll(req: Request, res: Response, next: NextFunction) {
    try {
      const rawPage = Number(req.query.page);
      const rawLimit = Number(req.query.limit);
      const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
      const limit =
        Number.isFinite(rawLimit) && rawLimit >= 1
          ? Math.min(1000, Math.floor(rawLimit))
          : 10;

      const repo = dataSource.getRepository(Product);

      const qb = repo
        .createQueryBuilder("product")
        .leftJoinAndSelect("product.creator", "creator")
        .leftJoinAndSelect("product.unitConversions", "unitConversions")
        .leftJoinAndSelect("product.variants", "variants")
        .leftJoinAndSelect("variants.ProductAttribute", "variantAttr")
        .leftJoinAndSelect("variants.ProductAttributeValue", "variantAttrVal")
        .leftJoinAndSelect("product.attributeValueLinks", "attributeValueLinks")
        .leftJoinAndSelect("attributeValueLinks.ProductAttributeValue", "linkValue")
        .leftJoinAndSelect("linkValue.ProductAttribute", "linkValueAttr")
        .orderBy("product.id", "DESC");

      const countQb = repo.createQueryBuilder("product");

      const showAll = isPrivilegedViewer(req);

      if (!showAll) {
        qb.andWhere("product.status = :status", { status: ProductStatus.ACTIVE });
        countQb.andWhere("product.status = :status", { status: ProductStatus.ACTIVE });
      }

      if (req.query.is_deleted === "true") {
        qb.andWhere("product.is_deleted = :is_deleted", { is_deleted: true });
        countQb.andWhere("product.is_deleted = :is_deleted", { is_deleted: true });
      } else if (req.query.is_deleted !== "all") {
        qb.andWhere("product.is_deleted = :is_deleted", { is_deleted: false });
        countQb.andWhere("product.is_deleted = :is_deleted", { is_deleted: false });
      }

      if (req.query.status) {
        const rawStatus = String(req.query.status).trim();
        const approvalMatch = normalizeEnumValue(rawStatus, PRODUCT_APPROVAL_STATUSES);
        const statusMatch = normalizeEnumValue(rawStatus, PRODUCT_STATUSES);

        if (PRODUCT_APPROVAL_STATUSES.includes(approvalMatch as ProductApprovalStatus)) {
          qb.andWhere("product.approval_status = :approval_status", {
            approval_status: approvalMatch,
          });
          countQb.andWhere("product.approval_status = :approval_status", {
            approval_status: approvalMatch,
          });
        } else if (PRODUCT_STATUSES.includes(statusMatch as ProductStatus)) {
          qb.andWhere("product.status = :status", { status: statusMatch });
          countQb.andWhere("product.status = :status", { status: statusMatch });
        } else {
          throw new ApiError(400, `Invalid status filter '${rawStatus}'`);
        }
      }

      if (req.query.product_type) {
        const rawType = String(req.query.product_type).trim();
        const normalizedType = normalizeEnumValue(rawType, PRODUCT_TYPES, {
          simple: ProductType.SINGLE,
        });
        if (!PRODUCT_TYPES.includes(normalizedType as ProductType)) {
          throw new ApiError(400, `Invalid product_type filter '${rawType}'`);
        }
        qb.andWhere("product.product_type = :product_type", {
          product_type: normalizedType,
        });
        countQb.andWhere("product.product_type = :product_type", {
          product_type: normalizedType,
        });
      }

      if (req.query.sale_channel) {
        const sc = String(req.query.sale_channel).trim().toLowerCase();
        if (sc === "online") {
          qb.andWhere("product.sale_channel IN (:...sc)", { sc: ["online", "both"] });
          countQb.andWhere("product.sale_channel IN (:...sc)", { sc: ["online", "both"] });
        } else if (sc === "offline") {
          qb.andWhere("product.sale_channel IN (:...sc)", { sc: ["offline", "both"] });
          countQb.andWhere("product.sale_channel IN (:...sc)", { sc: ["offline", "both"] });
        } else if (sc === "both") {
          qb.andWhere("product.sale_channel = :sc", { sc: "both" });
          countQb.andWhere("product.sale_channel = :sc", { sc: "both" });
        }
      }

      if (req.query.category) {
        const categoryFilter = String(req.query.category).trim();
        if (categoryFilter) {
          qb.andWhere("product.category = :category", {
            category: categoryFilter,
          });
          countQb.andWhere("product.category = :category", {
            category: categoryFilter,
          });
        }
      }

      if (req.query.search) {
        const trimmedSearch = String(req.query.search).trim();
        if (trimmedSearch) {
          const searchStr = `%${trimmedSearch}%`;
          qb.andWhere(
            "(LOWER(product.name) LIKE LOWER(:search) OR LOWER(product.barcode) LIKE LOWER(:search))",
            { search: searchStr }
          );
          countQb.andWhere(
            "(LOWER(product.name) LIKE LOWER(:search) OR LOWER(product.barcode) LIKE LOWER(:search))",
            { search: searchStr }
          );
        }
      }

      const total = await countQb.getCount();

      applyPagination(qb, page, limit);

      const data = await qb.getMany();

      return res.json({
        success: true,
        message: "Products fetched successfully",
        ...paginationResponse(sanitizeProducts(data), total, page, limit),
      });
    } catch (err) {
      next(err);
    }
  }

  // ================= GET BY ID =================
  @Get("/:id")
  async getById(req: Request, res: Response, next: NextFunction) {
    try {
      const productId = parsePositiveIntId(req.params.id, "product ID");
      const repo = dataSource.getRepository(Product);

      const data = await repo.findOne({
        where: { id: productId },
        relations: PRODUCT_RELATIONS,
      });

      if (!data) {
        throw new ApiError(404, "Product not found");
      }

      const showAll = isPrivilegedViewer(req);

      if (!showAll && (data.status !== ProductStatus.ACTIVE || data.is_deleted)) {
        throw new ApiError(404, "Product not found");
      }

      return res.json({
        success: true,
        data: sanitizeProduct(data),
      });
    } catch (err) {
      next(err);
    }
  }

  // ================= UPDATE =================
  @Put("/:id")
  @Middleware([
    uploadProductMedia.upload.fields([
      { name: "image", maxCount: 1 },
      { name: "images", maxCount: 10 },
      { name: "video", maxCount: 1 },
    ]),
    uploadProductMedia.compressor,
  ])
  async update(req: Request, res: Response, next: NextFunction) {
    const qr = dataSource.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();

    try {
      const productId = parsePositiveIntId(req.params.id, "product ID");
      const rawInput = req.body && typeof req.body === "object" ? req.body : {};
      const rawBody = stripReadOnlyKeys(rawInput, [
        "id",
        "created_at",
        "updated_at",
        "deleted_at",
        "is_deleted",
        "creator",
        "couponProducts",
        "Attributes",
        "qr_code",
        "unitConversions",
      ]);

      if (
        rawInput.unit_conversions === undefined &&
        rawInput.unitConversions !== undefined
      ) {
        rawBody.unit_conversions = rawInput.unitConversions;
      }

      const repo = qr.manager.getRepository(Product);
      const product = await repo.findOneBy({ id: productId });

      if (!product) {
        throw new ApiError(404, "Product not found");
      }

      const hasVariantsField = isArrayFieldProvided(rawBody.variants);
      const variantsInput = hasVariantsField
        ? normalizeVariantPayloads(parseJsonArrayField(rawBody.variants, "variants"))
        : [];

      const hasAttributeValuesField = isArrayFieldProvided(rawBody.attribute_values);
      const attributeValuesInput = hasAttributeValuesField
        ? normalizeAttributeValuePayloads(
            parseJsonArrayField(rawBody.attribute_values, "attribute_values")
          )
        : [];

      const hasUnitConversionsField = isArrayFieldProvided(rawBody.unit_conversions);
      const unitConversionsInput = hasUnitConversionsField
        ? normalizeUnitConversionPayloads(
            parseJsonArrayField(rawBody.unit_conversions, "unit_conversions")
          )
        : [];

      const { body, clearedFields, dateErrors } = normalizeProductRequestBody(rawBody);

      const dtoErrors = await validateAgainstDto(UpdateProductDto, {
        ...body,
        variants: undefined,
        attribute_values: undefined,
        unit_conversions:
          hasUnitConversionsField && unitConversionsInput.length > 0
            ? unitConversionsInput
            : undefined,
      });

      const variantShapeErrors = hasVariantsField
        ? await validateVariantPayloads(variantsInput)
        : {};

      const attributeValueShapeErrors = hasAttributeValuesField
        ? await validateAttributeValuePayloads(attributeValuesInput)
        : {};

      const combinedErrors = {
        ...dtoErrors,
        ...dateErrors,
        ...variantShapeErrors,
        ...attributeValueShapeErrors,
      };

      if (Object.keys(combinedErrors).length > 0) {
        throw new ApiError(422, "Validation Failed", combinedErrors);
      }

      const effectiveBarcode = clearedFields.has("barcode")
        ? null
        : body.barcode !== undefined
        ? body.barcode
        : product.barcode;

      if (body.barcode !== undefined && body.barcode !== product.barcode) {
        const isUnique = await checkBarcodeUniqueness(qr.manager, body.barcode, productId);
        if (!isUnique) {
          throw new ApiError(400, `Barcode '${body.barcode}' is already in use by another product or variant`);
        }
      }

      if (hasVariantsField && variantsInput.length > 0) {
        const refErrors = await validateVariantReferences(
          qr.manager,
          variantsInput,
          productId,
          effectiveBarcode
        );

        if (Object.keys(refErrors).length > 0) {
          throw new ApiError(400, "Invalid variant references", refErrors);
        }
      }

      if (hasAttributeValuesField && attributeValuesInput.length > 0) {
        const refErrors = await validateAttributeValueReferences(
          qr.manager,
          attributeValuesInput
        );

        if (Object.keys(refErrors).length > 0) {
          throw new ApiError(400, "Invalid attribute value references", refErrors);
        }
      }

      if (
        body.registration_id !== undefined &&
        Number(body.registration_id) !== product.registration_id
      ) {
        await validateUserReference(qr.manager, Number(body.registration_id));
      }

      const { image, video, images } = extractUploadedFiles(req);
      const existingImagesProvided =
        rawBody.existing_images !== undefined && !isUnsetToken(rawBody.existing_images);
      const currentProductImages = Array.isArray(product.images)
        ? product.images.filter((v) => typeof v === "string")
        : parseExistingImages(product.images);

      let finalImages = currentProductImages;
      if (images || existingImagesProvided) {
        const base = existingImagesProvided
          ? parseExistingImages(rawBody.existing_images)
          : currentProductImages;
        finalImages = [...base, ...(images || [])];
      }

      let finalImage = product.image;
      if (image) {
        finalImage = image;
      } else if (images || existingImagesProvided) {
        finalImage = finalImages.length > 0 ? finalImages[0] : null;
      } else if (isExplicitNullOrEmpty(rawBody.existing_image)) {
        finalImage = null;
      }

      let finalVideo = product.video;
      if (video) {
        finalVideo = video;
      } else if (isExplicitNullOrEmpty(rawBody.existing_video)) {
        finalVideo = null;
      }

      const resolveNullableValue = <T>(field: string, nextVal: T | undefined, currentVal: T | null): T | null => {
        if (clearedFields.has(field)) return null;
        return nextVal !== undefined ? nextVal : currentVal;
      };

      const user = (req as any).user;

      if (!isAdminUser(user)) {
        const variantRepo = qr.manager.getRepository(ProductVariant);
        const linkRepo = qr.manager.getRepository(ProductAttributeValueProduct);
        const ucRepo = qr.manager.getRepository(ProductUnitConversion);

        const currentVariants = await variantRepo.find({ where: { ProductId: product.id } });
        const currentAttributes = await linkRepo.find({ where: { ProductId: product.id } });
        const currentUnitConversions = await ucRepo.find({ where: { product_id: product.id } });

        const previousValues = {
          name: product.name,
          description: product.description,
          price: product.price,
          purchase_cost: product.purchase_cost,
          retail_price: product.retail_price,
          wholesale_price: product.wholesale_price,
          dealer_price: product.dealer_price,
          barcode: product.barcode,
          stock: product.stock,
          base_unit: product.base_unit,
          category: product.category,
          product_type: product.product_type,
          sale_channel: product.sale_channel,
          stock_in_hand: product.stock_in_hand,
          status: product.status,
          low_stock_threshold: product.low_stock_threshold,
          critical_stock_threshold: product.critical_stock_threshold,
          manufacture_date: product.manufacture_date,
          expiry_date: product.expiry_date,
          image: product.image,
          images: currentProductImages,
          video: product.video,
          variants: currentVariants,
          attribute_values: currentAttributes,
          unit_conversions: currentUnitConversions,
        };

        const newValues = {
          name: body.name ?? product.name,
          description: resolveNullableValue("description", body.description, product.description),
          price: body.price !== undefined ? Number(body.price) : product.price,
          purchase_cost: resolveNullableValue(
            "purchase_cost",
            body.purchase_cost !== undefined ? Number(body.purchase_cost) : undefined,
            product.purchase_cost
          ),
          retail_price: resolveNullableValue(
            "retail_price",
            body.retail_price !== undefined ? Number(body.retail_price) : undefined,
            product.retail_price
          ),
          wholesale_price: resolveNullableValue(
            "wholesale_price",
            body.wholesale_price !== undefined ? Number(body.wholesale_price) : undefined,
            product.wholesale_price
          ),
          dealer_price: resolveNullableValue(
            "dealer_price",
            body.dealer_price !== undefined ? Number(body.dealer_price) : undefined,
            product.dealer_price
          ),
          barcode: resolveNullableValue("barcode", body.barcode, product.barcode),
          stock: body.stock !== undefined ? Number(body.stock) : product.stock,
          base_unit: body.base_unit ?? product.base_unit,
          category: resolveNullableValue("category", body.category, product.category),
          product_type: body.product_type ?? product.product_type,
          sale_channel: body.sale_channel ?? product.sale_channel,
          stock_in_hand: body.stock_in_hand !== undefined ? Number(body.stock_in_hand) : product.stock_in_hand,
          status: body.status ?? product.status,
          low_stock_threshold: body.low_stock_threshold !== undefined ? Number(body.low_stock_threshold) : product.low_stock_threshold,
          critical_stock_threshold: body.critical_stock_threshold !== undefined ? Number(body.critical_stock_threshold) : product.critical_stock_threshold,
          manufacture_date: resolveNullableValue("manufacture_date", body.manufacture_date, product.manufacture_date),
          expiry_date: resolveNullableValue("expiry_date", body.expiry_date, product.expiry_date),
          image: finalImage,
          images: finalImages,
          video: finalVideo,
          variants: hasVariantsField ? variantsInput : currentVariants,
          attribute_values: hasAttributeValuesField ? attributeValuesInput : currentAttributes,
          unit_conversions: hasUnitConversionsField ? unitConversionsInput : currentUnitConversions,
        };

        const audit = {
          action: "UPDATE",
          user: user.email || user.username || `User ${user.userId}`,
          timestamp: new Date(),
          ip: (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() ?? req.ip,
          device: req.headers["user-agent"] as string,
          comment: "Product edit submission",
        };

        const approvalRepo = qr.manager.getRepository(ProductApproval);
        const approvalRequest = approvalRepo.create({
          product_id: product.id,
          branch_id: user.branchId || null,
          company_id: user.companyId || null,
          requested_by: user.email || user.username || `User ${user.userId}`,
          requested_by_id: user.userId,
          requested_date: new Date(),
          status: ApprovalStatus.PENDING,
          action_type: ApprovalActionType.UPDATE,
          previous_values: previousValues,
          new_values: newValues,
          audit_history: [audit],
        });

        await approvalRepo.save(approvalRequest);
        await qr.commitTransaction();

        try {
          const notificationRepo = dataSource.getRepository(Notification);
          const notification = notificationRepo.create({
            message: `Product "${product.name}" was modified and requires approval.`,
            type: "APPROVAL_REQUEST",
            product_id: product.id,
          });
          await notificationRepo.save(notification);
          emitSocketEvent("new-notification", notification);
        } catch (notifErr) {
          console.error("Failed to create notification on product update:", notifErr);
        }

        emitSocketEvent("approval-created", approvalRequest);

        return res.json({
          success: true,
          message: "Product update request submitted for approval",
          data: approvalRequest,
        });
      }

      product.name = body.name ?? product.name;
      product.description = resolveNullableValue("description", body.description, product.description);
      product.price = body.price ?? product.price;
      product.barcode = resolveNullableValue("barcode", body.barcode, product.barcode);
      product.stock = body.stock ?? product.stock;
      product.category = resolveNullableValue("category", body.category, product.category);
      product.registration_id = body.registration_id ?? product.registration_id;
      product.product_type = body.product_type ?? product.product_type;
      if (body.sale_channel !== undefined) product.sale_channel = body.sale_channel;
      product.stock_in_hand = body.stock_in_hand ?? product.stock_in_hand;
      product.status = body.status ?? product.status;
      if (body.approval_status !== undefined) product.approval_status = body.approval_status;
      if (body.base_unit !== undefined) product.base_unit = body.base_unit;

      product.purchase_cost = resolveNullableValue(
        "purchase_cost",
        body.purchase_cost !== undefined ? Number(body.purchase_cost) : undefined,
        product.purchase_cost
      );
      product.retail_price = resolveNullableValue(
        "retail_price",
        body.retail_price !== undefined ? Number(body.retail_price) : undefined,
        product.retail_price
      );
      product.wholesale_price = resolveNullableValue(
        "wholesale_price",
        body.wholesale_price !== undefined ? Number(body.wholesale_price) : undefined,
        product.wholesale_price
      );
      product.dealer_price = resolveNullableValue(
        "dealer_price",
        body.dealer_price !== undefined ? Number(body.dealer_price) : undefined,
        product.dealer_price
      );

      product.low_stock_threshold =
        body.low_stock_threshold !== undefined
          ? Number(body.low_stock_threshold)
          : product.low_stock_threshold;
      product.critical_stock_threshold =
        body.critical_stock_threshold !== undefined
          ? Number(body.critical_stock_threshold)
          : product.critical_stock_threshold;

      product.manufacture_date = resolveNullableValue(
        "manufacture_date",
        body.manufacture_date,
        product.manufacture_date
      );
      product.expiry_date = resolveNullableValue(
        "expiry_date",
        body.expiry_date,
        product.expiry_date
      );

      product.video = finalVideo;
      if (images || existingImagesProvided) {
        product.images = finalImages;
      }
      product.image = finalImage;

      await repo.save(product);

      let savedVariants: ProductVariant[] | undefined;

      if (hasVariantsField) {
        const variantRepo = qr.manager.getRepository(ProductVariant);
        const existingVariants = await variantRepo.find({
          where: { ProductId: productId },
        });

        const incomingIds = new Set(
          variantsInput
            .map((v) => Number(v.Id))
            .filter((id) => !Number.isNaN(id) && id > 0)
        );

        const toDelete = existingVariants.filter(
          (existing) => !incomingIds.has(existing.Id)
        );

        if (toDelete.length > 0) {
          await variantRepo.delete(toDelete.map((v) => v.Id));
        }

        const upserted: ProductVariant[] = [];

        for (const v of variantsInput) {
          const existing = v.Id
            ? existingVariants.find((ev) => ev.Id === v.Id)
            : undefined;

          if (existing) {
            existing.CompanyId = v.CompanyId ?? existing.CompanyId;
            if ((v as any)._clearBarcode) {
              existing.Barcode = null;
            } else if (v.Barcode !== undefined) {
              existing.Barcode = v.Barcode;
            }
            existing.Price = v.Price;
            existing.Stock = v.Stock;
            existing.ProductAttributeId = v.ProductAttributeId;
            existing.ProductAttributeValueId = v.ProductAttributeValueId;
            upserted.push(await variantRepo.save(existing));
          } else {
            const created = variantRepo.create({
              CompanyId: v.CompanyId ?? 0,
              ProductId: productId,
              Barcode: v.Barcode ?? null,
              Price: v.Price,
              Stock: v.Stock,
              ProductAttributeId: v.ProductAttributeId,
              ProductAttributeValueId: v.ProductAttributeValueId,
            });
            upserted.push(await variantRepo.save(created));
          }
        }

        savedVariants = upserted;
      }

      let savedAttributeValues: any[] | undefined;

      if (hasAttributeValuesField) {
        const linkRepo = qr.manager.getRepository(ProductAttributeValueProduct);
        await linkRepo.delete({ ProductId: productId });

        const uniqueLinks = deduplicateAttributeLinks(attributeValuesInput);
        const linkEntities = uniqueLinks.map((item) =>
          linkRepo.create({
            ProductId: productId,
            ProductAttributeValueId: item.ProductAttributeValueId,
          })
        );

        const savedLinks =
          linkEntities.length > 0 ? await linkRepo.save(linkEntities) : [];

        savedAttributeValues = savedLinks.map((link, i) => ({
          Id: link.Id,
          ProductAttributeId: uniqueLinks[i].ProductAttributeId,
          ProductAttributeValueId: link.ProductAttributeValueId,
        }));
      }

      let savedUnitConversions: ProductUnitConversion[] | undefined;

      if (hasUnitConversionsField) {
        const ucRepo = qr.manager.getRepository(ProductUnitConversion);
        await ucRepo.delete({ product_id: productId });
        if (unitConversionsInput.length > 0) {
          const ucEntities = unitConversionsInput.map((uc: any) =>
            ucRepo.create({
              product_id: productId,
              category: (uc.category || UnitCategory.COUNT) as UnitCategory,
              unit_name: uc.unit_name,
              unit_symbol: uc.unit_symbol || uc.unit_name,
              conversion_to_base: Number(uc.conversion_to_base) || 1.0,
              is_sale_unit: uc.is_sale_unit !== false,
              is_purchase_unit: uc.is_purchase_unit !== false,
            })
          );
          savedUnitConversions = await ucRepo.save(ucEntities);
        } else {
          savedUnitConversions = [];
        }
      }

      const updatedProduct = await repo.findOne({
        where: { id: productId },
        relations: PRODUCT_RELATIONS,
      });

      await qr.commitTransaction();

      const responseData: any = sanitizeProduct(updatedProduct || product);
      if (savedVariants !== undefined && responseData.product_type !== ProductType.SINGLE) {
        responseData.variants = responseData.variants ?? savedVariants;
      }
      if (savedAttributeValues !== undefined) {
        responseData.attribute_values = savedAttributeValues;
      }
      if (savedUnitConversions !== undefined) {
        responseData.unitConversions = savedUnitConversions;
      }

      emitSocketEvent("product-updated", responseData);

      return res.json({
        success: true,
        message: "Updated successfully",
        data: responseData,
      });
    } catch (err) {
      await safeRollback(qr);
      next(err);
    } finally {
      await qr.release();
    }
  }

  // ================= DELETE =================
  @Delete("/:id")
  async delete(req: Request, res: Response, next: NextFunction) {
    const qr = dataSource.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();

    try {
      const productId = parsePositiveIntId(req.params.id, "product ID");
      const repo = qr.manager.getRepository(Product);
      const product = await repo.findOneBy({ id: productId });

      if (!product) {
        throw new ApiError(404, "Product not found");
      }

      const permanent = req.query.permanent === "true";
      if (permanent) {
        await qr.manager
          .getRepository(ProductVariant)
          .delete({ ProductId: productId });

        await qr.manager
          .getRepository(ProductAttributeValueProduct)
          .delete({ ProductId: productId });

        await qr.manager
          .getRepository(ProductUnitConversion)
          .delete({ product_id: productId });

        await repo.delete(productId);
      } else {
        product.is_deleted = true;
        product.deleted_at = new Date();
        await repo.save(product);
      }

      await qr.commitTransaction();

      emitSocketEvent("product-deleted", { id: productId, permanent });

      return res.json({
        success: true,
        message: permanent
          ? "Product permanently deleted"
          : "Product soft deleted successfully",
      });
    } catch (err) {
      await safeRollback(qr);
      next(err);
    } finally {
      await qr.release();
    }
  }

  // ================= RESTORE =================
  @Put("/:id/restore")
  async restore(req: Request, res: Response, next: NextFunction) {
    try {
      const productId = parsePositiveIntId(req.params.id, "product ID");
      const repo = dataSource.getRepository(Product);
      const product = await repo.findOneBy({ id: productId });

      if (!product) {
        throw new ApiError(404, "Product not found");
      }

      product.is_deleted = false;
      product.deleted_at = null;
      await repo.save(product);

      emitSocketEvent("product-restored", { id: productId });

      return res.json({
        success: true,
        message: "Product restored successfully",
        data: sanitizeProduct(product),
      });
    } catch (err) {
      next(err);
    }
  }

  // ================= TOGGLE STATUS =================
  @Put("/:id/status")
  async toggleStatus(req: Request, res: Response, next: NextFunction) {
    try {
      const productId = parsePositiveIntId(req.params.id, "product ID");
      const rawBody = req.body || {};
      const repo = dataSource.getRepository(Product);
      const product = await repo.findOneBy({ id: productId });

      if (!product) {
        throw new ApiError(404, "Product not found");
      }

      if (!isBlankOrNullishToken(rawBody.status)) {
        const normalizedStatus = normalizeEnumValue(rawBody.status, PRODUCT_STATUSES);
        if (!PRODUCT_STATUSES.includes(normalizedStatus as ProductStatus)) {
          throw new ApiError(422, "Validation Failed", {
            status: [`status must be one of: ${PRODUCT_STATUSES.join(", ")}`],
          });
        }
        product.status = normalizedStatus as ProductStatus;
      } else {
        product.status =
          product.status === ProductStatus.ACTIVE
            ? ProductStatus.INACTIVE
            : ProductStatus.ACTIVE;
      }

      await repo.save(product);
      const sanitized = sanitizeProduct(product);
      emitSocketEvent("product-updated", sanitized);

      return res.json({
        success: true,
        message: `Product status updated to ${product.status}`,
        data: sanitized,
      });
    } catch (err) {
      next(err);
    }
  }

  // ================= EXPORT PRODUCTS =================
  @Get("/export")
  async exportProducts(req: Request, res: Response, next: NextFunction) {
    try {
      const repo = dataSource.getRepository(Product);
      const products = await repo.find({
        where: { is_deleted: false },
        relations: {
          unitConversions: true,
          variants: {
            ProductAttribute: true,
            ProductAttributeValue: true,
          },
          attributeValueLinks: {
            ProductAttributeValue: {
              ProductAttribute: true,
            },
          },
        },
        order: { id: "DESC" },
      });

      const format = String(req.query.format || "json").toLowerCase();
      if (format === "csv") {
        const csvRows = [
          [
            "ID",
            "Name",
            "Barcode",
            "Price",
            "Stock",
            "Category",
            "Product Type",
            "Status",
            "Approval Status",
          ],
        ];
        for (const p of products) {
          csvRows.push([
            String(p.id),
            `"${(p.name || "").replace(/"/g, '""')}"`,
            `"${(p.barcode || "").replace(/"/g, '""')}"`,
            String(p.price ?? 0),
            String(p.stock ?? 0),
            `"${(p.category || "").replace(/"/g, '""')}"`,
            p.product_type || "",
            p.status || "",
            p.approval_status || "",
          ]);
        }
        res.header("Content-Type", "text/csv");
        res.attachment("products.csv");
        return res.send(csvRows.map((row) => row.join(",")).join("\n"));
      }

      return res.json({
        success: true,
        message: "Products exported successfully",
        data: sanitizeProducts(products),
      });
    } catch (err) {
      next(err);
    }
  }

  // ================= IMPORT PRODUCTS =================
  @Post("/import")
  async importProducts(req: Request, res: Response, next: NextFunction) {
    const qr = dataSource.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    try {
      const rawBody = req.body || {};
      const uploadedFile = (req as any).file as Express.Multer.File | undefined;

      let productsData: any[] = [];

      if (uploadedFile?.buffer) {
        productsData = parseCsvRecords(uploadedFile.buffer.toString("utf8"));
      } else if (Array.isArray(rawBody.products)) {
        productsData = rawBody.products;
      } else if (typeof rawBody.products === "string") {
        try {
          const parsed = JSON.parse(rawBody.products);
          if (!Array.isArray(parsed)) {
            throw new ApiError(422, "products must be a JSON array");
          }
          productsData = parsed;
        } catch (err) {
          if (err instanceof ApiError) throw err;
          throw new ApiError(422, "Invalid JSON in products field");
        }
      }

      if (!Array.isArray(productsData) || productsData.length === 0) {
        throw new ApiError(400, "No products provided for import");
      }

      const repo = qr.manager.getRepository(Product);
      const user = (req as any).user;
      const defaultRegId = parsePositiveIntId(
        !isBlankOrNullishToken(rawBody.registration_id)
          ? rawBody.registration_id
          : user?.userId ?? 1,
        "registration_id"
      );
      await validateUserReference(qr.manager, defaultRegId);

      const createdProducts: Product[] = [];
      const seenNames = new Set<string>();
      const seenBarcodes = new Set<string>();

      for (let i = 0; i < productsData.length; i++) {
        const item = productsData[i];
        if (!item || typeof item !== "object") continue;

        const name = typeof item.name === "string" ? item.name.trim() : "";
        if (!name || item.price === undefined || item.price === null || item.price === "") {
          continue;
        }

        const price = Number(item.price);
        if (!Number.isFinite(price) || price < 0) {
          throw new ApiError(422, `Row ${i + 1}: price must be a non-negative number`);
        }

        const stock = item.stock !== undefined && item.stock !== "" ? Number(item.stock) : 0;
        if (!Number.isInteger(stock) || stock < 0 || stock > 2147483647) {
          throw new ApiError(422, `Row ${i + 1}: stock must be a non-negative integer`);
        }

        const lowerName = name.toLowerCase();
        if (seenNames.has(lowerName)) {
          throw new ApiError(400, `Duplicate product name '${name}' in import batch`);
        }
        seenNames.add(lowerName);

        const existingByName = await repo.findOne({
          where: { name, is_deleted: false },
          select: { id: true },
        });
        if (existingByName) {
          throw new ApiError(400, `A product with the name '${name}' already exists.`);
        }

        let barcode: string | null = null;
        if (!isBlankOrNullishToken(item.barcode)) {
          barcode = String(item.barcode).trim();
          if (!/^\d{8,14}$/.test(barcode)) {
            throw new ApiError(422, `Row ${i + 1}: barcode '${barcode}' must be 8–14 digits`);
          }
          if (seenBarcodes.has(barcode)) {
            throw new ApiError(400, `Duplicate barcode '${barcode}' in import batch`);
          }
          seenBarcodes.add(barcode);
          const bcUnique = await checkBarcodeUniqueness(qr.manager, barcode);
          if (!bcUnique) {
            throw new ApiError(400, `Product with barcode '${barcode}' already exists.`);
          }
        }

        const productType = item.product_type
          ? normalizeEnumValue(item.product_type, PRODUCT_TYPES, { simple: ProductType.SINGLE })
          : ProductType.SINGLE;
        if (!PRODUCT_TYPES.includes(productType as ProductType)) {
          throw new ApiError(422, `Row ${i + 1}: invalid product_type '${item.product_type}'`);
        }

        const saleChannel = item.sale_channel
          ? normalizeEnumValue(item.sale_channel, SALE_CHANNELS)
          : SaleChannel.BOTH;
        if (!SALE_CHANNELS.includes(saleChannel as SaleChannel)) {
          throw new ApiError(422, `Row ${i + 1}: invalid sale_channel '${item.sale_channel}'`);
        }

        const status = item.status
          ? normalizeEnumValue(item.status, PRODUCT_STATUSES)
          : ProductStatus.ACTIVE;
        if (!PRODUCT_STATUSES.includes(status as ProductStatus)) {
          throw new ApiError(422, `Row ${i + 1}: invalid status '${item.status}'`);
        }

        const approvalStatus = item.approval_status
          ? normalizeEnumValue(item.approval_status, PRODUCT_APPROVAL_STATUSES)
          : ProductApprovalStatus.PUBLISHED;
        if (!PRODUCT_APPROVAL_STATUSES.includes(approvalStatus as ProductApprovalStatus)) {
          throw new ApiError(422, `Row ${i + 1}: invalid approval_status '${item.approval_status}'`);
        }

        const mfgDate = item.manufacture_date !== undefined
          ? normalizeProductDate(item.manufacture_date, `products[${i}].manufacture_date`) ?? null
          : null;
        const expDate = item.expiry_date !== undefined
          ? normalizeProductDate(item.expiry_date, `products[${i}].expiry_date`) ?? null
          : null;

        const rowRegId = !isBlankOrNullishToken(item.registration_id)
          ? parsePositiveIntId(item.registration_id, `Row ${i + 1} registration_id`)
          : defaultRegId;
        if (rowRegId !== defaultRegId) {
          await validateUserReference(qr.manager, rowRegId);
        }

        const product = repo.create({
          name,
          description: !isBlankOrNullishToken(item.description)
            ? String(item.description).trim()
            : null,
          price,
          stock,
          stock_in_hand: stock,
          barcode,
          base_unit: !isBlankOrNullishToken(item.base_unit)
            ? String(item.base_unit).trim()
            : "Piece",
          category: !isBlankOrNullishToken(item.category)
            ? String(item.category).trim()
            : null,
          product_type: productType as ProductType,
          sale_channel: saleChannel as SaleChannel,
          status: status as ProductStatus,
          approval_status: approvalStatus as ProductApprovalStatus,
          manufacture_date: mfgDate,
          expiry_date: expDate,
          registration_id: rowRegId,
        });

        await repo.save(product);
        createdProducts.push(product);
      }

      if (createdProducts.length === 0) {
        throw new ApiError(400, "No valid product rows found (name and price are required)");
      }

      await qr.commitTransaction();

      return res.json({
        success: true,
        message: `Successfully imported ${createdProducts.length} product(s)`,
        data: sanitizeProducts(createdProducts),
      });
    } catch (err) {
      await safeRollback(qr);
      next(err);
    } finally {
      await qr.release();
    }
  }

  // ================= APPROVE PRODUCT =================
  async approveProduct(req: any, res: Response, next: NextFunction) {
    try {
      const productId = parsePositiveIntId(req.params.id, "product ID");
      const rawBody = req.body || {};
      const action = rawBody.action || "APPROVE";
      const comment = rawBody.comment || rawBody.remarks || rawBody.rejection_reason;
      const user = req.user;

      if (action === "PUBLISH") {
        const productRepo = dataSource.getRepository(Product);
        const product = await productRepo.findOneBy({ id: productId });
        if (!product) {
          return res.status(404).json({ success: false, message: "Product not found" });
        }
        product.approval_status = ProductApprovalStatus.PUBLISHED;
        await productRepo.save(product);

        const approvalRepo = dataSource.getRepository(ProductApproval);
        const approval = await approvalRepo.findOne({
          where: { product_id: productId },
          order: { id: "DESC" },
        });
        if (approval) {
          const audit = {
            action: "PUBLISH",
            user: user?.email || user?.username || `User ${user?.userId}`,
            timestamp: new Date(),
            ip: (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() ?? req.ip,
            device: req.headers["user-agent"] as string,
            comment: comment || "Product published",
          };
          approval.audit_history = approval.audit_history
            ? [...approval.audit_history, audit]
            : [audit];
          await approvalRepo.save(approval);
        }

        const sanitized = sanitizeProduct(product);
        emitSocketEvent("product-updated", sanitized);

        return res.json({
          success: true,
          message: "Product published successfully",
          data: sanitized,
        });
      }

      const approvalRepo = dataSource.getRepository(ProductApproval);
      const pendingApproval = await approvalRepo.findOne({
        where: { product_id: productId, status: ApprovalStatus.PENDING },
        order: { id: "DESC" },
      });

      if (!pendingApproval) {
        return res.status(404).json({
          success: false,
          message: "Pending approval request not found for this product",
        });
      }

      req.body = {
        ...rawBody,
        action,
        comment,
      };
      req.params.id = String(pendingApproval.id);

      const { ApprovalsController } = require("./approvals.Controller");
      const approvalsControllerInstance = new ApprovalsController();
      return approvalsControllerInstance.takeAction(req, res, next);
    } catch (err) {
      next(err);
    }
  }
}
