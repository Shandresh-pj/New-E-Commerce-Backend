import {
  Request,
  Response,
} from "express";

import {
  Controller,
  Post,
  Get,
  Delete,
  Swagger,
} from "../decorators";

import dataSource from "../config/database";

import { Cart, Product } from "../entities/products";
import { ProductStatus } from "../dto/products.dto";

@Controller("/cart")
export class CartController {
  // =========================
  // ADD TO CART
  // =========================
  @Post("/add")
  @Swagger("Add To Cart", "Add product to cart")
  async addToCart(req: any, res: Response) {
    try {
      const userId = Number(req.user?.userId || req.user?.id || req.user?.user_id);
      if (!Number.isInteger(userId) || userId <= 0) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
      }

      const rawProductId = req.body?.product_id ?? req.body?.productId;
      const productId = Number(rawProductId);
      if (!Number.isInteger(productId) || productId <= 0) {
        return res.status(400).json({
          success: false,
          message: "product_id must be a positive integer",
        });
      }

      const rawQty = req.body?.quantity ?? 1;
      const quantity = Number(rawQty);
      if (!Number.isInteger(quantity) || quantity === 0) {
        return res.status(400).json({
          success: false,
          message: "quantity must be a non-zero integer",
        });
      }

      const cartRepo = dataSource.getRepository(Cart);
      const productRepo = dataSource.getRepository(Product);

      const product = await productRepo.findOne({
        where: { id: productId },
      });

      if (!product || product.is_deleted) {
        return res.status(404).json({
          success: false,
          message: "Product not found",
        });
      }

      if (product.status !== ProductStatus.ACTIVE) {
        return res.status(403).json({
          success: false,
          message: "This product is not active and cannot be added to the cart.",
        });
      }

      let cart = await cartRepo.findOne({
        where: {
          user: { id: userId },
          product: { id: productId },
        },
        relations: {
          user: true,
          product: true,
        },
      });

      if (cart) {
        const nextQty = cart.quantity + quantity;
        if (nextQty <= 0) {
          await cartRepo.delete(cart.id);
          return res.json({
            success: true,
            removed: true,
            message: "Cart item removed",
            data: null,
          });
        }
        cart.quantity = nextQty;
      } else {
        if (quantity <= 0) {
          return res.status(400).json({
            success: false,
            message: "quantity must be greater than zero for a new cart item",
          });
        }
        cart = cartRepo.create({
          user_id: userId,
          product_id: productId,
          quantity,
          user: { id: userId } as any,
          product: { id: productId } as any,
        });
      }

      const saved = await cartRepo.save(cart);

      return res.json({
        success: true,
        message: "Cart updated successfully",
        data: {
          ...saved,
          product: saved.product || product,
        },
      });
    } catch (err: any) {
      console.error("[addToCart Error]:", err);
      return res.status(500).json({ success: false, message: err.message || "Failed to add to cart" });
    }
  }

  // =========================
  // GET CART
  // =========================
  @Get("/")
  async getCart(req: any, res: any) {
    try {
      const userId = Number(req.user?.userId || req.user?.id || req.user?.user_id);
      if (!Number.isInteger(userId) || userId <= 0) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
      }

      const cartRepo = dataSource.getRepository(Cart);

      const data = await cartRepo.find({
        where: {
          user: { id: userId },
        },
        relations: {
          product: true,
        },
        order: {
          id: "DESC",
        },
      });

      const subtotal = data.reduce((sum, item) => {
        const unitPrice = Number(
          (item.product as any)?.retail_price ?? (item.product as any)?.mrp ?? 0
        );
        return sum + (Number.isFinite(unitPrice) ? unitPrice : 0) * Number(item.quantity || 1);
      }, 0);

      const itemCount = data.reduce((sum, item) => sum + Number(item.quantity || 1), 0);

      return res.json({
        success: true,
        data,
        subtotal: Math.round(subtotal * 100) / 100,
        itemCount,
      });
    } catch (err: any) {
      console.error("[getCart Error]:", err);
      return res.status(500).json({ success: false, message: err.message || "Failed to fetch cart" });
    }
  }

  // =========================
  // REMOVE ITEM
  // =========================
  @Delete("/:id")
  async remove(req: any, res: any) {
    try {
      const userId = Number(req.user?.userId || req.user?.id || req.user?.user_id);
      if (!Number.isInteger(userId) || userId <= 0) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
      }

      const targetId = Number(req.params.id);
      if (!Number.isInteger(targetId) || targetId <= 0) {
        return res.status(400).json({ success: false, message: "Invalid cart item id" });
      }

      const cartRepo = dataSource.getRepository(Cart);

      let item = await cartRepo.findOne({
        where: { id: targetId },
        relations: { user: true },
      });

      if (item) {
        const ownerId = Number(item.user?.id ?? item.user_id);
        if (ownerId !== userId && !req.user?.isSuperAdmin) {
          return res.status(403).json({ success: false, message: "Forbidden" });
        }
      } else {
        // Fallback: allow deleting logged-in user's own cart entry if product_id was supplied
        item = await cartRepo.findOne({
          where: {
            user: { id: userId },
            product: { id: targetId },
          },
          relations: { user: true },
        });
      }

      if (!item) {
        return res.status(404).json({ success: false, message: "Cart item not found" });
      }

      await cartRepo.delete(item.id);

      return res.json({
        success: true,
        message: "Cart item removed",
        data: { id: item.id, product_id: item.product_id },
      });
    } catch (err: any) {
      console.error("[removeCartItem Error]:", err);
      return res.status(500).json({ success: false, message: err.message || "Failed to remove cart item" });
    }
  }
}