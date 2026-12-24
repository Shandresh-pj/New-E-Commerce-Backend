import { Request, Response } from "express";
import { Controller, Get, Post, Delete, Middleware, Swagger } from "../decorators";
import dataSource from "../config/database";
import { DeliveryTracking, DeliveryAssignment } from "../entities/delivery.entity";
import { Order } from "../entities/order";
import { TenantService } from "../middleware/tenantFilter.middleware";
import authenticateMiddleware from "../middleware/authenticate.middleware";
import { EmailService, getFrontendUrl } from "../utils/sendEmailOtp";

@Controller("/delivery-tracking")
export class DeliveryTrackingController {

  // ==========================================
  // START DELIVERY
  // ==========================================
  @Post("/start")
  @Middleware([authenticateMiddleware])
  @Swagger("Start Delivery", "Delivery boy starts delivery assignment with pickup and delivery coordinates")
  async startDelivery(req: any, res: Response) {
    try {
      const repo = dataSource.getRepository(DeliveryTracking);
      const companyId = Number(req.user?.companyId || req.user?.company_id || 1);
      const branchId = Number(req.user?.branchId || 1);

      const tracking = repo.create({
        ...req.body,
        company_id: companyId,
        branch_id: branchId,
        status: req.body.status || "ON_THE_WAY",
        pickup_address: req.body.pickup_address || "Store Hub Address",
        pickup_latitude: Number(req.body.pickup_latitude || 40.7278),
        pickup_longitude: Number(req.body.pickup_longitude || -74.0260),
        delivery_address: req.body.delivery_address || "Customer Shipping Address",
        delivery_latitude: Number(req.body.delivery_latitude || 40.7030),
        delivery_longitude: Number(req.body.delivery_longitude || -73.9910),
        latitude: Number(req.body.latitude || 40.7128),
        longitude: Number(req.body.longitude || -74.0060)
      });

      const trackingObj = (await repo.save(tracking as any)) as any;

      if (trackingObj?.order_id) {
        dataSource.getRepository(Order).findOne({
          where: { id: Number(trackingObj.order_id) },
          relations: { user: true },
        }).then((ord) => {
          if (ord?.user?.email) {
            EmailService.sendShippingUpdate(
              ord.user.email,
              ord.user.name || trackingObj.customer_name || "Customer",
              String(ord.invoice_no || ord.id),
              String(trackingObj.status || "Out for Delivery").replace(/_/g, " "),
              String(trackingObj.invoice_no || `TRK-${ord.id}`),
              String(trackingObj.delivery_boy_name || "SVK MART Express"),
              String(trackingObj.eta || "Today"),
              `${getFrontendUrl()}/orders/${encodeURIComponent(String(ord.id))}`
            ).catch(() => {});
          }
        }).catch(() => {});
      }

      return res.json({
        success: true,
        message: "Delivery started successfully",
        data: trackingObj
      });
    } catch (err: any) {
      console.error("[DeliveryTrackingController] startDelivery error:", err.message);
      return res.status(500).json({ success: false, message: err.message || "Failed to start delivery" });
    }
  }

  // ==========================================
  // UPDATE LIVE LOCATION
  // ==========================================
  @Post("/location")
  @Middleware([authenticateMiddleware])
  @Swagger("Update Location", "Update delivery rider live latitude and longitude")
  async updateLocation(req: any, res: Response) {
    try {
      const repo = dataSource.getRepository(DeliveryTracking);
      const companyId = Number(req.user?.companyId || req.user?.company_id || 1);
      const branchId = Number(req.user?.branchId || 1);

      const tracking = repo.create({
        ...req.body,
        company_id: companyId,
        branch_id: branchId,
        latitude: Number(req.body.latitude),
        longitude: Number(req.body.longitude)
      });

      await repo.save(tracking);

      return res.json({
        success: true,
        message: "Live location updated",
        data: tracking
      });
    } catch (err: any) {
      console.error("[DeliveryTrackingController] updateLocation error:", err.message);
      return res.status(500).json({ success: false, message: err.message || "Failed to update location" });
    }
  }

  // ==========================================
  // GET TRACKING BY ORDER
  // ==========================================
  @Get("/order/:order_id")
  @Middleware([authenticateMiddleware])
  @Swagger("Track Order", "Get live order tracking with pickup and delivery coordinates")
  async getTracking(req: any, res: Response) {
    try {
      const tracking = await dataSource.getRepository(DeliveryTracking).find({
        where: { order_id: Number(req.params.order_id) },
        order: { id: "DESC" }
      });

      return res.json({
        success: true,
        data: tracking
      });
    } catch (err: any) {
      console.error("[DeliveryTrackingController] getTracking error:", err.message);
      return res.status(500).json({ success: false, message: err.message || "Failed to get order tracking" });
    }
  }

  // ==========================================
  // GET ALL TRACKINGS
  // ==========================================
  @Get("/")
  @Middleware([authenticateMiddleware])
  @Swagger("Get Tracking List", "Fetch all active delivery tracking records with pickup and destination coordinates")
  async getAll(req: any, res: Response) {
    try {
      const companyId = Number(req.user?.companyId || req.user?.company_id || 1);

      const repo = dataSource.getRepository(DeliveryTracking);
      const data = await repo.find({
        where: { company_id: companyId },
        order: { id: "DESC" }
      });

      return res.json({
        success: true,
        count: data.length,
        data
      });
    } catch (err: any) {
      console.error("[DeliveryTrackingController] getAll error:", err.message);
      return res.status(500).json({ success: false, message: err.message || "Failed to fetch tracking list" });
    }
  }

  // ==========================================
  // MARK DELIVERED
  // ==========================================
  @Post("/delivered/:id")
  @Middleware([authenticateMiddleware])
  @Swagger("Mark Delivered", "Mark order trip as delivered")
  async delivered(req: Request, res: Response) {
    try {
      const repo = dataSource.getRepository(DeliveryTracking);
      await repo.update(req.params.id, { status: "DELIVERED" });

      return res.json({
        success: true,
        message: "Order delivered successfully"
      });
    } catch (err: any) {
      console.error("[DeliveryTrackingController] delivered error:", err.message);
      return res.status(500).json({ success: false, message: err.message || "Failed to mark delivered" });
    }
  }

  // ==========================================
  // DELETE TRACKING
  // ==========================================
  @Delete("/:id")
  @Middleware([authenticateMiddleware])
  async deleteTracking(req: Request, res: Response) {
    try {
      const repo = dataSource.getRepository(DeliveryTracking);
      await repo.delete(req.params.id);

      return res.json({
        success: true,
        message: "Tracking record deleted"
      });
    } catch (err: any) {
      console.error("[DeliveryTrackingController] deleteTracking error:", err.message);
      return res.status(500).json({ success: false, message: err.message || "Failed to delete tracking" });
    }
  }
}