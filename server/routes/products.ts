import { Router } from 'express';
import { ProductCategory, Role } from '@prisma/client';
import { prisma } from '../db.js';
import { getRequestStore } from '../helpers/tenant.js';
import { requireRole } from '../auth/middleware.js';

export const productsRouter = Router();

function mapPrismaCategory(cat: string): ProductCategory {
  const normalized = cat.toUpperCase().replace('-', '_');
  if (normalized in ProductCategory) {
    return normalized as ProductCategory;
  }
  return ProductCategory.BORDO;
}

function formatProduct(product: any) {
  return {
    id: product.id,
    name: product.name,
    sku: product.sku || undefined,
    category: product.category.toLowerCase() as string,
    price: Number(product.price),
    pixPrice: product.pixPrice ? Number(product.pixPrice) : undefined,
    stock: product.stock,
    minStock: product.minStock,
    dimensions: product.dimensions || undefined,
    colors: product.colors || [],
    imageUrl: product.imageUrl,
    description: product.description || undefined,
    active: product.active,
  };
}

// GET /api/products - Lista todos os produtos da loja (todos os papéis)
productsRouter.get('/', async (req, res) => {
  try {
    const store = getRequestStore(req);
    const products = await prisma.product.findMany({
      where: {
        storeId: store.id,
        active: req.query.all === 'true' ? undefined : true,
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json(products.map(formatProduct));
  } catch (error: any) {
    console.error('Erro ao buscar produtos:', error);
    res.status(500).json({ error: error?.message || 'Falha ao buscar produtos' });
  }
});

// GET /api/products/:id/image - Serve a foto do produto para o chat.
// A `Message.mediaUrl` guarda este caminho (curto) em vez do base64: o polling de 5s do chat
// não pode baixar centenas de KB por mensagem. Protegido por sessão e escopo `storeId`.
productsRouter.get('/:id/image', async (req, res) => {
  try {
    const store = getRequestStore(req);
    const id = String(req.params.id);

    const product = await prisma.product.findFirst({
      where: { id, storeId: store.id },
      select: { imageUrl: true },
    });

    if (!product) {
      return res.status(404).json({ error: 'Produto não encontrado.' });
    }

    const image = (product.imageUrl ?? '').trim();
    const dataUri = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(image);

    if (dataUri) {
      const [, mime, base64] = dataUri;
      const buffer = Buffer.from(base64, 'base64');
      if (!buffer.length) {
        return res.status(404).json({ error: 'Produto sem foto válida.' });
      }
      res.setHeader('Content-Type', mime.toLowerCase());
      res.setHeader('Content-Length', String(buffer.length));
      // Curto o suficiente para acompanhar trocas de foto no catálogo, longo o bastante para o chat.
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.send(buffer);
    }

    if (/^https?:\/\//i.test(image)) {
      return res.redirect(302, image);
    }

    if (image.startsWith('/')) {
      return res.redirect(302, image);
    }

    return res.status(404).json({ error: 'Produto sem foto.' });
  } catch (error: any) {
    console.error('Erro ao servir foto do produto:', error);
    res.status(500).json({ error: error?.message || 'Falha ao servir foto do produto' });
  }
});

// POST /api/products - Cadastra novo produto (ADMIN)
productsRouter.post('/', requireRole(Role.ADMIN), async (req, res) => {
  try {
    const store = getRequestStore(req);
    const {
      name,
      sku,
      category,
      price,
      pixPrice,
      stock,
      minStock,
      dimensions,
      colors,
      imageUrl,
      description,
    } = req.body;

    if (!name || price === undefined) {
      return res.status(400).json({ error: 'Nome e preço são obrigatórios' });
    }

    const created = await prisma.product.create({
      data: {
        storeId: store.id,
        name,
        sku: sku || null,
        category: mapPrismaCategory(category || 'bordo'),
        price: Number(price),
        pixPrice: pixPrice ? Number(pixPrice) : null,
        stock: Number(stock) || 0,
        minStock: Number(minStock) || 3,
        dimensions: dimensions || null,
        colors: Array.isArray(colors) ? colors : [],
        imageUrl: imageUrl || '/imagens/produtos/mala-bordo-rose.jpg',
        description: description || null,
        active: true,
      },
    });

    res.status(201).json(formatProduct(created));
  } catch (error: any) {
    console.error('Erro ao criar produto:', error);
    res.status(500).json({ error: error?.message || 'Falha ao criar produto' });
  }
});

// PUT /api/products/:id - Atualiza produto existente (ADMIN)
productsRouter.put('/:id', requireRole(Role.ADMIN), async (req, res) => {
  try {
    const store = getRequestStore(req);
    const id = String(req.params.id);
    const {
      name,
      sku,
      category,
      price,
      pixPrice,
      stock,
      minStock,
      dimensions,
      colors,
      imageUrl,
      description,
      active,
    } = req.body;

    const dataToUpdate: any = {};
    if (name !== undefined) dataToUpdate.name = name;
    if (sku !== undefined) dataToUpdate.sku = sku;
    if (category !== undefined) dataToUpdate.category = mapPrismaCategory(category);
    if (price !== undefined) dataToUpdate.price = Number(price);
    if (pixPrice !== undefined) dataToUpdate.pixPrice = pixPrice ? Number(pixPrice) : null;
    if (stock !== undefined) dataToUpdate.stock = Number(stock);
    if (minStock !== undefined) dataToUpdate.minStock = Number(minStock);
    if (dimensions !== undefined) dataToUpdate.dimensions = dimensions;
    if (colors !== undefined) dataToUpdate.colors = colors;
    if (imageUrl !== undefined) dataToUpdate.imageUrl = imageUrl;
    if (description !== undefined) dataToUpdate.description = description;
    if (active !== undefined) dataToUpdate.active = Boolean(active);

    const updated = await prisma.product.update({
      where: { id, storeId: store.id },
      data: dataToUpdate,
    });

    res.json(formatProduct(updated));
  } catch (error: any) {
    if (error?.code === 'P2025') {
      return res.status(404).json({ error: 'Produto não encontrado.' });
    }
    console.error('Erro ao atualizar produto:', error);
    res.status(500).json({ error: error?.message || 'Falha ao atualizar produto' });
  }
});

// PATCH /api/products/:id/stock - Atualiza quantidade em estoque (+/- delta) (ADMIN)
productsRouter.patch('/:id/stock', requireRole(Role.ADMIN), async (req, res) => {
  try {
    const store = getRequestStore(req);
    const id = String(req.params.id);
    const { delta } = req.body;

    if (delta === undefined || typeof delta !== 'number') {
      return res.status(400).json({ error: 'Delta numérico é obrigatório' });
    }

    const current = await prisma.product.findFirst({
      where: { id, storeId: store.id },
      select: { stock: true },
    });

    if (!current) {
      return res.status(404).json({ error: 'Produto não encontrado' });
    }

    const newStock = Math.max(0, current.stock + delta);

    const updated = await prisma.product.update({
      where: { id, storeId: store.id },
      data: { stock: newStock },
    });

    res.json(formatProduct(updated));
  } catch (error: any) {
    console.error('Erro ao alterar estoque:', error);
    res.status(500).json({ error: error?.message || 'Falha ao alterar estoque' });
  }
});

// DELETE /api/products/:id - Remove produto (ADMIN)
productsRouter.delete('/:id', requireRole(Role.ADMIN), async (req, res) => {
  try {
    const store = getRequestStore(req);
    const id = String(req.params.id);
    await prisma.product.delete({
      where: { id, storeId: store.id },
    });
    res.json({ success: true, id });
  } catch (error: any) {
    if (error?.code === 'P2025') {
      return res.status(404).json({ error: 'Produto não encontrado.' });
    }
    console.error('Erro ao excluir produto:', error);
    res.status(500).json({ error: error?.message || 'Falha ao excluir produto' });
  }
});
