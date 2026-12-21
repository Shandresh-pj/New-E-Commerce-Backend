import { Request, Response, NextFunction } from "express";

interface CustomError extends Error {
  status?: number;
  statusCode?: number;
  errors?: any;
  code?: string;
  sqlMessage?: string;
  details?: any;
}

const errorHandler = (
  error: CustomError,
  req: Request,
  res: Response,
  next: NextFunction
): void => {

  const isProd = process.env.NODE_ENV === "production";

  // SECURITY: Log full error server-side only — never expose stack/code to clients.
  console.error("ERROR:", {
    name: error.name,
    message: error.message,
    // Do NOT log req.body — may contain passwords/tokens.
    path: req.path,
    method: req.method,
  });

  let statusCode = 500;
  let message = "Internal Server Error";

  /* ── BASE ERROR ─────────────────────────────────────────────────────── */
  if (error.status || error.statusCode) {
    statusCode = error.status || error.statusCode || statusCode;
    message = error.message;
  }

  /* ── JWT ERRORS ─────────────────────────────────────────────────────── */
  if (error.name === "JsonWebTokenError") {
    statusCode = 401;
    message = "Invalid Token";
  }

  if (error.name === "TokenExpiredError") {
    statusCode = 401;
    message = "Token Expired";
  }

  /* ── VALIDATION ERROR ───────────────────────────────────────────────── */
  if (error.name === "ValidationError") {
    statusCode = 400;
    message = error.message;
  }

  /* ── DATABASE & UNIQUE ERRORS ───────────────────────────────────────── */
  if (error.code === "ER_DUP_ENTRY" || error.code === "23505") {
    statusCode = 409;
    message = "Duplicate record found";
  }

  if (
    error.code === "ER_NO_REFERENCED_ROW_2" ||
    error.code === "ER_ROW_IS_REFERENCED_2" ||
    error.code === "23503"
  ) {
    statusCode = 400;
    message = "Foreign key constraint failed or referenced record does not exist";
  }

  if (error.code === "22P02") {
    statusCode = 400;
    message = "Invalid parameters or invalid ID data format";
  }

  if (error.code === "22007" || error.code === "22008" || error.code === "ER_TRUNCATED_WRONG_VALUE") {
    statusCode = 400;
    message = "Invalid date or time format";
  }

  if (error.code === "22001" || error.code === "ER_DATA_TOO_LONG") {
    statusCode = 400;
    message = "Input value exceeds maximum allowed length";
  }

  if (error.code === "22003" || error.code === "ER_WARN_DATA_OUT_OF_RANGE") {
    statusCode = 400;
    message = "Numeric value is out of range";
  }

  if (error.code === "23502" || error.code === "ER_BAD_NULL_ERROR") {
    statusCode = 400;
    message = "Required column value cannot be null";
  }

  if (error.code === "23514") {
    statusCode = 400;
    message = "Input value violates column constraints";
  }

  /* ── UPLOAD & JSON PARSE ERRORS ─────────────────────────────────────── */
  if (error.name === "MulterError") {
    statusCode = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    if (error.code === "LIMIT_FILE_SIZE") {
      message = "Uploaded file exceeds the maximum allowed size.";
    } else if (error.code === "LIMIT_FILE_COUNT") {
      message = "Too many files uploaded in a single request.";
    } else if (error.code === "LIMIT_UNEXPECTED_FILE") {
      message = `Unexpected upload field: ${(error as any).field || "unknown"}`;
    } else {
      message = error.message || "File upload error";
    }
  } else if (
    error.message?.startsWith("File type not allowed:") ||
    error.message?.startsWith("File extension does not match its type") ||
    error.message?.startsWith("Unsupported image format") ||
    error.message?.startsWith("Only CSV files")
  ) {
    statusCode = 400;
    message = error.message || "File upload error";
  }

  if ((error as any).type === "entity.parse.failed" || (error instanceof SyntaxError && "body" in error)) {
    statusCode = 400;
    message = "Invalid JSON request body";
  }

  /* ── TYPEORM ERRORS ─────────────────────────────────────────────────── */
  if (error.name === "EntityNotFoundError") {
    statusCode = 404;
    message = "Record not found";
  }

  /* ── DATABASE ERROR ─────────────────────────────────────────────────── */
  if (error.sqlMessage) {
    statusCode = statusCode === 500 ? 400 : statusCode;
    // SECURITY: Never expose raw SQL error messages (table/column names) to clients.
    message = isProd ? "Database Query Error" : error.sqlMessage;
  }

  /* ── FINAL RESPONSE ─────────────────────────────────────────────────── */
  const response: any = {
    success: false,
    statusCode,
    message,
    timestamp: new Date().toISOString(),
    // SECURITY: path exposed in non-prod only — prevents internal API path enumeration.
    ...(isProd ? {} : { path: req.originalUrl, method: req.method }),
  };

  if (error.errors) {
    response.errors = error.errors;
  }

  /* ── DEV ONLY DEBUG INFO ────────────────────────────────────────────── */
  if (!isProd) {
    response.error = {
      name: error.name,
      stack: error.stack,
      code: error.code || null,
      details: error.details || null,
    };
  }

  res.status(statusCode).json(response);
};

export default errorHandler;
