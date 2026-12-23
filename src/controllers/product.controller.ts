import { AuthRequest } from '../middlewares/auth.middleware';
import { Request, Response, NextFunction } from 'express';
import { ProductService } from '../services/product.service';

export class ProductController {
  private productService: ProductService;

  constructor() {
    this.productService = new ProductService();
  }

  public getProducts = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const products = await this.productService.getProducts(req.query);
      res.status(200).json(products);
    } catch (error) {
      next(error);
    }
  };

  public getCategories = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const categories = await this.productService.getCategories();
      res.status(200).json({ status: 'success', data: categories });
    } catch (error) {
      next(error);
    }
  };

  public createCategory = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await this.productService.createCategory(req.body?.name, req.body?.parent);
      res.status(201).json({ status: 'success' });
    } catch (error) {
      next(error);
    }
  };

  public deleteCategory = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await this.productService.deleteCategory(req.params.name as string, req.query.parent as string | undefined);
      res.status(200).json({ status: 'success' });
    } catch (error) {
      next(error);
    }
  };

  public getTags = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const tags = await this.productService.getTags();
      res.status(200).json({ status: 'success', data: tags });
    } catch (error) {
      next(error);
    }
  };

  public getProductById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const product = await this.productService.getProductById(req.params.id as string);
      res.status(200).json(product);
    } catch (error) {
      next(error);
    }
  };

  public getFeatured = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const products = await this.productService.getFeaturedProducts();
      res.status(200).json(products);
    } catch (error) {
      next(error);
    }
  };

  public createProduct = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      // Purchase costs are admin-only: staff can add products but not their purchase bills.
      const body = req.user?.isAdmin ? req.body : { ...req.body, purchaseBill: undefined };
      const product = await this.productService.createProduct(body, req.user?._id?.toString());
      res.status(201).json(product);
    } catch (error) {
      next(error);
    }
  };

  public updateProduct = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const product = await this.productService.updateProduct(req.params.id as string, req.body, req.user?._id?.toString());
      res.status(200).json(product);
    } catch (error) {
      next(error);
    }
  };

  public deleteProduct = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await this.productService.deleteProduct(req.params.id as string);
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  };
}
