import { Request, Response, NextFunction } from "express";
import { dthService } from "../services/dth/dth.service";

function getUserId(req: any): number {
  return Number(req.user?.userId ?? req.user?.id ?? req.user?.user_id ?? 0);
}

function getIdempotencyKey(req: Request): string | undefined {
  const raw = req.headers["idempotency-key"];
  if (typeof raw === "string" && raw.trim().length > 0) return raw.trim().slice(0, 120);
  return undefined;
}

export class DthController {
  // ── Public DTH Registration (separate from legacy /api/auth/register) ──────
  async register(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await dthService.registerDthUser(req.body);
      return res.status(201).json({
        success: true,
        message: "DTH account registered successfully. Please sign in.",
        data: result.user,
        dealerProfile: result.dealerProfile,
      });
    } catch (err) {
      next(err);
    }
  }

  // ── Catalog ────────────────────────────────────────────────────────────────
  async listPacks(_req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.listPacks();
      return res.status(200).json({
        success: true,
        data,
        meta: {
          source: "database_catalog",
          sourceLabel: "Live database catalog (static auto-seeding disabled)",
          isProviderSourced: false,
          count: data.length,
          fetchedAt: new Date().toISOString(),
        },
      });
    } catch (err) {
      next(err);
    }
  }

  async listChannels(_req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.listChannels();
      return res.status(200).json({
        success: true,
        data,
        meta: {
          source: "database_catalog",
          sourceLabel: "Live database catalog (static auto-seeding disabled)",
          isProviderSourced: false,
          count: data.length,
          fetchedAt: new Date().toISOString(),
        },
      });
    } catch (err) {
      next(err);
    }
  }

  // ── Connections ────────────────────────────────────────────────────────────
  async listConnections(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.listConnections(getUserId(req));
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async addConnection(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.addConnection(getUserId(req), req.body);
      return res.status(201).json({ success: true, message: "DTH connection linked", data });
    } catch (err) {
      next(err);
    }
  }

  async removeConnection(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.removeConnection(getUserId(req), Number(req.params.id));
      return res.status(200).json({ success: true, message: "DTH connection removed", data });
    } catch (err) {
      next(err);
    }
  }

  async setDefaultConnection(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.setDefaultConnection(getUserId(req), Number(req.params.id));
      return res.status(200).json({ success: true, message: "Default connection updated", data });
    } catch (err) {
      next(err);
    }
  }

  async toggleAutoPay(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.toggleAutoPay(getUserId(req), Number(req.params.id));
      return res.status(200).json({ success: true, message: "Auto-Pay updated", data });
    } catch (err) {
      next(err);
    }
  }

  async updateConnectionPack(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.updateConnectionPack(
        getUserId(req),
        Number(req.params.id),
        req.body
      );
      return res.status(200).json({ success: true, message: "Pack & channels updated", data });
    } catch (err) {
      next(err);
    }
  }

  // ── Signal Refresh & Customer Recharge ─────────────────────────────────────
  async refreshSignal(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.refreshSignal(
        getUserId(req),
        req.body,
        getIdempotencyKey(req)
      );
      const isOk =
        data.status === "EXECUTED" ||
        data.status === "ACCEPTED" ||
        data.status === "PENDING" ||
        data.status === "SUBMITTED";
      return res.status(200).json({ success: isOk, status: data.status, message: data.message, data });
    } catch (err) {
      next(err);
    }
  }

  async listSignalRefreshHistory(req: any, res: Response, next: NextFunction) {
    try {
      const limit = Number(req.query.limit || 10);
      const role = String(req.user?.userType || "");
      const isAdmin = role === "Admin" || role === "Super_Admin";
      const data = await dthService.listSignalRefreshHistory(getUserId(req), limit, isAdmin);
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async getSignalRefreshStatus(req: any, res: Response, next: NextFunction) {
    try {
      const role = String(req.user?.userType || "");
      const isAdmin = role === "Admin" || role === "Super_Admin";
      const data = await dthService.getSignalRefreshStatus(
        getUserId(req),
        String(req.params.refreshId),
        isAdmin
      );
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async getSignalProvidersHealth(_req: Request, res: Response, next: NextFunction) {
    try {
      const data = dthService.getSignalProvidersHealth();
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async customerRecharge(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.customerRecharge(
        getUserId(req),
        req.body,
        getIdempotencyKey(req)
      );
      return res.status(200).json({
        success: true,
        message: "message" in data ? data.message : "Recharge completed",
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  // ── Dealer Operations ──────────────────────────────────────────────────────
  async lookupSubscriber(req: any, res: Response, next: NextFunction) {
    try {
      const operatorId = typeof req.query.operatorId === "string" ? req.query.operatorId : undefined;
      const data = await dthService.lookupSubscriber(
        getUserId(req),
        String(req.params.subscriberId),
        operatorId
      );
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async getDealerProfile(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.getDealerProfile(getUserId(req));
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async listDealerCustomers(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.listDealerCustomers(getUserId(req));
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async toggleSaveDealerCustomer(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.toggleSaveDealerCustomer(getUserId(req), req.body);
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async createDealerWalletTopupOrder(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.createDealerWalletTopupOrder(
        getUserId(req),
        Number(req.body.amount)
      );
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async topUpDealerWallet(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.topUpDealerWallet(
        getUserId(req),
        req.body,
        getIdempotencyKey(req)
      );
      return res.status(200).json({ success: true, message: "Wallet updated", data });
    } catch (err) {
      next(err);
    }
  }

  async dealerRecharge(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.dealerRecharge(
        getUserId(req),
        req.body,
        getIdempotencyKey(req)
      );
      return res.status(200).json({
        success: true,
        message: "message" in data ? data.message : "Dealer recharge completed",
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  async listDealerWalletTransactions(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.listDealerWalletTransactions(getUserId(req));
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  // ── Transactions & Tickets ─────────────────────────────────────────────────
  async listTransactions(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.listTransactions(getUserId(req));
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async listTickets(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.listTickets(getUserId(req));
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async createTicket(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.createTicket(getUserId(req), req.body);
      return res.status(201).json({ success: true, message: "Support ticket raised", data });
    } catch (err) {
      next(err);
    }
  }

  async resolveTicket(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.resolveTicket(getUserId(req), String(req.params.id));
      return res.status(200).json({ success: true, message: "Support ticket resolved", data });
    } catch (err) {
      next(err);
    }
  }

  // ── Admin Console Handlers ─────────────────────────────────────────────────
  async adminOverview(_req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminGetOverview();
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async adminDealers(req: Request, res: Response, next: NextFunction) {
    try {
      const search = typeof req.query.search === "string" ? req.query.search : undefined;
      const data = await dthService.adminListDealers(search);
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async adminUpdateCommission(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminUpdateDealerCommission(
        Number(req.params.id),
        Number(req.body.commissionRate)
      );
      return res.status(200).json({ success: true, message: "Commission rate updated", data });
    } catch (err) {
      next(err);
    }
  }

  async adminAdjustWallet(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminAdjustDealerWallet(
        Number(req.params.id),
        Number(req.body.amount),
        String(req.body.reason),
        getUserId(req)
      );
      return res.status(200).json({ success: true, message: "Dealer wallet adjusted", data });
    } catch (err) {
      next(err);
    }
  }

  async adminConnections(req: Request, res: Response, next: NextFunction) {
    try {
      const search = typeof req.query.search === "string" ? req.query.search : undefined;
      const operatorId = typeof req.query.operatorId === "string" ? req.query.operatorId : undefined;
      const data = await dthService.adminListConnections(search, operatorId);
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async adminTransactions(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminListTransactions({
        search: typeof req.query.search === "string" ? req.query.search : undefined,
        type: typeof req.query.type === "string" ? req.query.type : undefined,
        operatorId: typeof req.query.operatorId === "string" ? req.query.operatorId : undefined,
      });
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async adminTickets(req: Request, res: Response, next: NextFunction) {
    try {
      const status = typeof req.query.status === "string" ? req.query.status : undefined;
      const data = await dthService.adminListTickets(status);
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async adminUpdateTicketStatus(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminUpdateTicketStatus(
        String(req.params.id),
        req.body.status,
        req.body.etaText
      );
      return res.status(200).json({ success: true, message: "Ticket status updated", data });
    } catch (err) {
      next(err);
    }
  }

  async adminPacks(_req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminListPacks();
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async adminCreatePack(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminUpsertPack(req.body);
      return res.status(201).json({ success: true, message: "Pack created", data });
    } catch (err) {
      next(err);
    }
  }

  async adminUpdatePack(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminUpsertPack(req.body, Number(req.params.id));
      return res.status(200).json({ success: true, message: "Pack updated", data });
    } catch (err) {
      next(err);
    }
  }

  async adminTogglePack(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminTogglePack(Number(req.params.id));
      return res.status(200).json({ success: true, message: "Pack status updated", data });
    } catch (err) {
      next(err);
    }
  }

  async adminChannels(_req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminListChannels();
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async adminCreateChannel(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminUpsertChannel(req.body);
      return res.status(201).json({ success: true, message: "Channel created", data });
    } catch (err) {
      next(err);
    }
  }

  async adminUpdateChannel(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminUpsertChannel(req.body, Number(req.params.id));
      return res.status(200).json({ success: true, message: "Channel updated", data });
    } catch (err) {
      next(err);
    }
  }

  async adminToggleChannel(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminToggleChannel(Number(req.params.id));
      return res.status(200).json({ success: true, message: "Channel status updated", data });
    } catch (err) {
      next(err);
    }
  }

  // ── Extended Admin CRUD Handlers ───────────────────────────────────────────
  async adminListUsers(_req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminListUsers();
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async adminCreateDealer(req: any, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminCreateDealer(req.body, getUserId(req));
      return res.status(201).json({ success: true, message: "Dealer created", data });
    } catch (err) {
      next(err);
    }
  }

  async adminUpdateDealer(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminUpdateDealer(Number(req.params.id), req.body);
      return res.status(200).json({ success: true, message: "Dealer updated", data });
    } catch (err) {
      next(err);
    }
  }

  async adminDealerWalletTransactions(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminGetDealerWalletTransactions(Number(req.params.id));
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async adminDeleteDealer(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminDeleteDealer(Number(req.params.id));
      return res.status(200).json({ success: true, message: "Dealer removed and deactivated", data });
    } catch (err) {
      next(err);
    }
  }

  async adminCreateConnection(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminCreateConnection(req.body);
      return res.status(201).json({ success: true, message: "Connection created", data });
    } catch (err) {
      next(err);
    }
  }

  async adminUpdateConnection(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminUpdateConnection(Number(req.params.id), req.body);
      return res.status(200).json({ success: true, message: "Connection updated", data });
    } catch (err) {
      next(err);
    }
  }

  async adminDeleteConnection(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminDeleteConnection(Number(req.params.id));
      return res.status(200).json({ success: true, message: "Connection deleted", data });
    } catch (err) {
      next(err);
    }
  }

  async adminRefreshConnectionSignal(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminRefreshConnectionSignal(Number(req.params.id));
      return res.status(200).json({ success: true, message: data.message, data });
    } catch (err) {
      next(err);
    }
  }

  async adminUpdateTransactionStatus(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminUpdateTransactionStatus(
        Number(req.params.id),
        req.body.status
      );
      return res.status(200).json({ success: true, message: "Transaction status updated", data });
    } catch (err) {
      next(err);
    }
  }

  async adminDeleteTransaction(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminDeleteTransaction(Number(req.params.id));
      return res.status(200).json({ success: true, message: "Transaction deleted", data });
    } catch (err) {
      next(err);
    }
  }

  async adminPayments(req: Request, res: Response, next: NextFunction) {
    try {
      const status = typeof req.query.status === "string" ? req.query.status : undefined;
      const data = await dthService.adminListPayments(status);
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async adminCreateTicket(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminCreateTicket(req.body);
      return res.status(201).json({ success: true, message: "Support ticket created", data });
    } catch (err) {
      next(err);
    }
  }

  async adminUpdateTicket(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminUpdateTicket(String(req.params.id), req.body);
      return res.status(200).json({ success: true, message: "Support ticket updated", data });
    } catch (err) {
      next(err);
    }
  }

  async adminDeleteTicket(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminDeleteTicket(String(req.params.id));
      return res.status(200).json({ success: true, message: "Support ticket deleted", data });
    } catch (err) {
      next(err);
    }
  }

  async adminDeletePack(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminDeletePack(Number(req.params.id));
      return res.status(200).json({ success: true, message: "Pack deleted", data });
    } catch (err) {
      next(err);
    }
  }

  async adminDeleteChannel(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.adminDeleteChannel(Number(req.params.id));
      return res.status(200).json({ success: true, message: "Channel deleted", data });
    } catch (err) {
      next(err);
    }
  }

  // ── Real-Time Universal Lookup, Plans, Channels, Last-5 Tx & Status ────────
  async adminProviderHealth(_req: Request, res: Response, next: NextFunction) {
    try {
      const data = dthService.getProviderHealth();
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async listOperators(_req: Request, res: Response, next: NextFunction) {
    try {
      const data = dthService.getOperatorsAndCapabilities();
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async universalLookup(req: any, res: Response, next: NextFunction) {
    try {
      const role = req.user?.userType || req.user?.role;
      const data = await dthService.universalLookup(getUserId(req), role, req.body);
      const response = { success: true, data };
      console.log("[POST /dth/lookup] Response:", JSON.stringify({
        success: true,
        subscriberId: data.subscriberId,
        operatorId: data.operatorId,
        provider: data.provider?.id,
        subscriberStatus: data.subscriberStatus,
        subscriber: data.subscriber,
        currentPackage: data.currentPackage,
        availablePlansCount: data.availablePlans?.length ?? 0,
        packagesStatus: data.packagesStatus,
        channelsStatus: data.channelsStatus,
        appTransactionsCount: data.transactions?.appTransactions?.length ?? 0,
      }, null, 2));
      return res.status(200).json(response);
    } catch (err) {
      next(err);
    }
  }

  async getSubscriberProfile(req: any, res: Response, next: NextFunction) {
    try {
      const role = req.user?.userType || req.user?.role;
      const operatorId = typeof req.query.operatorId === "string" ? req.query.operatorId : undefined;
      const forceRefresh = String(req.query.forceRefresh || "").toLowerCase() === "true";
      const data = await dthService.getSubscriberProfile(
        getUserId(req),
        role,
        String(req.params.subscriberId),
        operatorId,
        forceRefresh
      );
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async getSubscriberPackages(req: any, res: Response, next: NextFunction) {
    try {
      const role = req.user?.userType || req.user?.role;
      const data = await dthService.getSubscriberPackages(
        getUserId(req),
        role,
        String(req.params.subscriberId),
        {
          operatorId: typeof req.query.operatorId === "string" ? req.query.operatorId : undefined,
          search: typeof req.query.search === "string" ? req.query.search : undefined,
          language: typeof req.query.language === "string" ? req.query.language : undefined,
          category: typeof req.query.category === "string" ? req.query.category : undefined,
          sort: typeof req.query.sort === "string" ? req.query.sort : undefined,
          forceRefresh: String(req.query.forceRefresh || "").toLowerCase() === "true",
        }
      );
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async getSubscriberChannels(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await dthService.getSubscriberChannels(String(req.params.subscriberId), {
        operatorId: typeof req.query.operatorId === "string" ? req.query.operatorId : undefined,
        category: typeof req.query.category === "string" ? req.query.category : undefined,
        language: typeof req.query.language === "string" ? req.query.language : undefined,
        quality: typeof req.query.quality === "string" ? req.query.quality : undefined,
        search: typeof req.query.search === "string" ? req.query.search : undefined,
      });
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async getSubscriberTransactions(req: any, res: Response, next: NextFunction) {
    try {
      const role = req.user?.userType || req.user?.role;
      const limit = req.query.limit ? Number(req.query.limit) : 5;
      const operatorId =
        typeof req.query.operatorId === "string" && req.query.operatorId.trim()
          ? (req.query.operatorId.trim() as any)
          : undefined;
      const data = await dthService.getSubscriberTransactions(
        getUserId(req),
        role,
        String(req.params.subscriberId),
        limit,
        operatorId
      );
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async getTransactionDetail(req: any, res: Response, next: NextFunction) {
    try {
      const role = req.user?.userType || req.user?.role;
      const data = await dthService.getTransactionDetail(
        getUserId(req),
        role,
        String(req.params.transactionId)
      );
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  async getRechargeStatus(req: any, res: Response, next: NextFunction) {
    try {
      const role = req.user?.userType || req.user?.role;
      const data = await dthService.getRechargeStatus(
        getUserId(req),
        role,
        String(req.params.transactionId)
      );
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }
}
