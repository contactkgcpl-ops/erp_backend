import { Response } from 'express';
import { AuthRequest } from '../../middleware/auth.middleware';
import { OrderService } from './order.service';

export class OrderController {
  static async getCustomers(req: AuthRequest, res: Response) {
    try {
      const companyId = req.user!.companyId;
      const customers = await OrderService.getCustomers(companyId);
      return res.json({ success: true, data: customers });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: error.message });
    }
  }

  static async getEmployees(req: AuthRequest, res: Response) {
    try {
      const companyId = req.user!.companyId;
      const employees = await OrderService.getEmployees(companyId, req.user);
      return res.json({ success: true, data: employees });
    } catch (error: any) {
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }

  static async getCompany(req: AuthRequest, res: Response) {
    try {
      const companyId = req.user!.companyId;
      const company = await OrderService.getCompany(companyId);
      return res.json({ success: true, data: company });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: error.message });
    }
  }

  static async getDashboardMetrics(req: AuthRequest, res: Response) {
    try {
      const companyId = req.user!.companyId;
      const { startDate, endDate } = req.query as { startDate?: string; endDate?: string };
      const metrics = await OrderService.getDashboardMetrics(companyId, { startDate, endDate }, req.user);
      return res.json({ success: true, data: metrics });
    } catch (error: any) {
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }

  static async getOrders(req: AuthRequest, res: Response) {
    try {
      const companyId = req.user!.companyId;
      const query = req.query;

      if (query.export === 'excel') {
        const buffer = await OrderService.exportOrders(companyId, query, req.user);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename=Sales_Orders_${new Date().toISOString().split('T')[0]}.xlsx`);
        return res.send(buffer);
      }

      const result = await OrderService.getOrders(companyId, query, req.user);
      return res.json({
        success: true,
        data: result.orders,
        pagination: result.pagination
      });
    } catch (error: any) {
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }

  static async getOrderById(req: AuthRequest, res: Response) {
    try {
      const companyId = req.user!.companyId;
      const { id } = req.params;
      const order = await OrderService.getOrderById(id, companyId, req.user);
      return res.json({ success: true, data: order });
    } catch (error: any) {
      const status = error.statusCode || (error.message.includes('not found') ? 404 : 500);
      return res.status(status).json({ success: false, message: error.message });
    }
  }

  static async createOrder(req: AuthRequest, res: Response) {
    try {
      const companyId = req.user!.companyId;
      const userId = req.user!.id;
      const userName = `${req.user!.firstName || ''} ${req.user!.lastName || ''}`.trim() || 'System User';

      const order = await OrderService.createOrder(companyId, req.body, userId, userName);
      return res.status(201).json({
        success: true,
        message: 'Order created successfully',
        data: order
      });
    } catch (error: any) {
      return res.status(400).json({ success: false, message: error.message });
    }
  }

  static async updateOrder(req: AuthRequest, res: Response) {
    try {
      const companyId = req.user!.companyId;
      const userId = req.user!.id;
      const userName = `${req.user!.firstName || ''} ${req.user!.lastName || ''}`.trim() || 'System User';
      const { id } = req.params;

      const order = await OrderService.updateOrder(id, companyId, req.body, userId, userName, req.user);
      return res.json({
        success: true,
        message: 'Order updated successfully',
        data: order
      });
    } catch (error: any) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
  }

  static async updateOrderStatus(req: AuthRequest, res: Response) {
    try {
      const companyId = req.user!.companyId;
      const userId = req.user!.id;
      const userName = `${req.user!.firstName || ''} ${req.user!.lastName || ''}`.trim() || 'System User';
      const { id } = req.params;
      const { status, reason } = req.body;

      if (!status) {
        return res.status(400).json({ success: false, message: 'Status is required' });
      }

      const order = await OrderService.updateOrderStatus(id, companyId, status, userId, userName, reason, req.user);
      return res.json({
        success: true,
        message: `Order status updated to ${status}`,
        data: order
      });
    } catch (error: any) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
  }

  static async approveOrder(req: AuthRequest, res: Response) {
    try {
      const companyId = req.user!.companyId;
      const userId = req.user!.id;
      const userName = `${req.user!.firstName || ''} ${req.user!.lastName || ''}`.trim() || 'Approver';
      const { id } = req.params;

      const order = await OrderService.approveOrder(id, companyId, userId, userName, req.user);
      return res.json({
        success: true,
        message: 'Order approved successfully',
        data: order
      });
    } catch (error: any) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
  }

  static async rejectOrder(req: AuthRequest, res: Response) {
    try {
      const companyId = req.user!.companyId;
      const userId = req.user!.id;
      const userName = `${req.user!.firstName || ''} ${req.user!.lastName || ''}`.trim() || 'Approver';
      const { id } = req.params;
      const { reason } = req.body;

      const order = await OrderService.rejectOrder(id, companyId, reason, userId, userName, req.user);
      return res.json({
        success: true,
        message: 'Order rejected',
        data: order
      });
    } catch (error: any) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
  }

  static async cancelOrder(req: AuthRequest, res: Response) {
    try {
      const companyId = req.user!.companyId;
      const userId = req.user!.id;
      const userName = `${req.user!.firstName || ''} ${req.user!.lastName || ''}`.trim() || 'User';
      const { id } = req.params;
      const { reason } = req.body;

      const order = await OrderService.cancelOrder(id, companyId, reason, userId, userName, req.user);
      return res.json({
        success: true,
        message: 'Order cancelled successfully',
        data: order
      });
    } catch (error: any) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
  }

  static async recordPayment(req: AuthRequest, res: Response) {
    try {
      const companyId = req.user!.companyId;
      const userId = req.user!.id;
      const userName = `${req.user!.firstName || ''} ${req.user!.lastName || ''}`.trim() || 'Accounts';
      const { id } = req.params;

      const order = await OrderService.recordPayment(id, companyId, req.body, userId, userName, req.user);
      return res.json({
        success: true,
        message: 'Payment recorded successfully',
        data: order
      });
    } catch (error: any) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
  }

  static async getActivities(req: AuthRequest, res: Response) {
    try {
      const companyId = req.user!.companyId;
      const { id } = req.params;
      const activities = await OrderService.getActivities(id, companyId, req.user);
      return res.json({ success: true, data: activities });
    } catch (error: any) {
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }

  static async getDocuments(req: AuthRequest, res: Response) {
    try {
      const companyId = req.user!.companyId;
      const { id } = req.params;
      const documents = await OrderService.getDocuments(id, companyId, req.user);
      return res.json({ success: true, data: documents });
    } catch (error: any) {
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }

  static async addDocument(req: AuthRequest, res: Response) {
    try {
      const companyId = req.user!.companyId;
      const userId = req.user!.id;
      const userName = `${req.user!.firstName || ''} ${req.user!.lastName || ''}`.trim() || 'User';
      const { id } = req.params;

      const doc = await OrderService.addDocument(id, companyId, req.body, userId, userName, req.user);
      return res.status(201).json({
        success: true,
        message: 'Document uploaded successfully',
        data: doc
      });
    } catch (error: any) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
  }

  static async downloadPdf(req: AuthRequest, res: Response) {
    try {
      const companyId = req.user!.companyId;
      const { id } = req.params;
      const buffer = await OrderService.generateOrderPdf(id, companyId, req.user);

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="Order_${id}.pdf"`);
      return res.send(buffer);
    } catch (error: any) {
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }
}
