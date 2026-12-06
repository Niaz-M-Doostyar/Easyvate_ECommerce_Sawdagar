const express = require('express');
const router = express.Router();
const prisma = require('../lib/prisma');
const { paginate } = require('../lib/utils');
const { optionalAuth } = require('../middleware/auth');

const resolveCategoryFilter = async (category) => {
  if (!category) return undefined;
  const numericId = parseInt(category, 10);
  if (!Number.isNaN(numericId)) return numericId;
  const found = await prisma.category.findUnique({ where: { slug: category }, select: { id: true } });
  return found?.id;
};

const buildOrderBy = (sort) => {
  if (sort === 'price_low' || sort === 'price_asc') return { retailPrice: 'asc' };
  if (sort === 'price_high' || sort === 'price_desc') return { retailPrice: 'desc' };
  if (sort === 'name' || sort === 'name_asc') return { nameEn: 'asc' };
  return { createdAt: 'desc' };
};

// GET /api/products
router.get('/', optionalAuth, async (req, res) => {
  try {
    const { skip, take, page, limit } = paginate(req.query.page, req.query.limit);
    const { category, sort, minPrice, maxPrice, search, q, sponsoredOnly, inStock, supplierId } = req.query;

    const where = { status: 'approved', isDeleted: false };
    const categoryId = await resolveCategoryFilter(category);
    if (category && !categoryId) {
      return res.json({ products: [], total: 0, totalPages: 1, pagination: { page, limit, total: 0, totalPages: 1 } });
    }
    if (categoryId) where.categoryId = categoryId;
    if (supplierId) {
      const parsedSupplierId = parseInt(supplierId, 10);
      if (!Number.isInteger(parsedSupplierId) || parsedSupplierId <= 0) {
        return res.status(400).json({ error: 'Invalid supplier ID' });
      }
      where.supplierId = parsedSupplierId;
    }
    if (minPrice || maxPrice) {
      where.retailPrice = {};
      if (minPrice) where.retailPrice.gte = parseFloat(minPrice);
      if (maxPrice) where.retailPrice.lte = parseFloat(maxPrice);
    }
    if (sponsoredOnly === 'true' || sponsoredOnly === '1') {
      where.isSponsored = true;
    }
    if (inStock === 'true' || inStock === '1') {
      where.stock = { gt: 0 };
    }
    const term = (search || q || '').trim();
    if (term) {
      where.OR = [
        { nameEn: { contains: term } },
        { namePs: { contains: term } },
        { nameDr: { contains: term } },
        { descEn: { contains: term } },
        { descPs: { contains: term } },
        { descDr: { contains: term } },
      ];
    }

    const include = {
      images: { orderBy: { sortOrder: 'asc' }, take: 5 },
      category: true,
      supplier: { select: { id: true, companyName: true, fullName: true, supplierVerified: true, province: true } },
    };
    if (sort === 'best_seller') {
      const ranked = await prisma.orderItem.groupBy({
        by: ['productId'],
        where: { order: { status: 'delivered' }, product: where },
        _sum: { quantity: true },
        orderBy: [{ _sum: { quantity: 'desc' } }, { productId: 'asc' }],
      });
      const ids = ranked.slice(skip, skip + take).map((row) => row.productId);
      const matches = ids.length
        ? await prisma.product.findMany({ where: { ...where, id: { in: ids } }, include })
        : [];
      const byId = new Map(matches.map((product) => [product.id, product]));
      const total = ranked.length;
      const totalPages = Math.max(1, Math.ceil(total / limit));
      return res.json({
        products: ids.map((id) => byId.get(id)).filter(Boolean),
        total,
        totalPages,
        pagination: { page, limit, total, totalPages },
      });
    }

    const [products, total] = await Promise.all([
      prisma.product.findMany({
        where,
        include,
        orderBy: buildOrderBy(sort),
        skip,
        take,
      }),
      prisma.product.count({ where }),
    ]);

    const totalPages = Math.max(1, Math.ceil(total / limit));
    res.json({
      products,
      total,
      totalPages,
      pagination: { page, limit, total, totalPages },
    });
  } catch (err) {
    console.error('Products error:', err);
    res.status(500).json({ error: 'Failed to fetch products' });
  }
});

// GET /api/products/search
router.get('/search', async (req, res) => {
  try {
    const { skip, take, page, limit } = paginate(req.query.page, req.query.limit);
    const { q, category, sort, minPrice, maxPrice, sponsoredOnly } = req.query;

    const where = { status: 'approved', isDeleted: false };
    if (q) {
      where.OR = [
        { nameEn: { contains: q } },
        { namePs: { contains: q } },
        { nameDr: { contains: q } },
        { descEn: { contains: q } },
        { descPs: { contains: q } },
        { descDr: { contains: q } },
      ];
    }
    const categoryId = await resolveCategoryFilter(category);
    if (category && !categoryId) {
      return res.json({ products: [], total: 0, totalPages: 1, pagination: { page, limit, total: 0, totalPages: 1 } });
    }
    if (categoryId) where.categoryId = categoryId;
    if (minPrice || maxPrice) {
      where.retailPrice = {};
      if (minPrice) where.retailPrice.gte = parseFloat(minPrice);
      if (maxPrice) where.retailPrice.lte = parseFloat(maxPrice);
    }
    if (sponsoredOnly === 'true' || sponsoredOnly === '1') where.isSponsored = true;

    const orderBy = buildOrderBy(sort);

    const [products, total] = await Promise.all([
      prisma.product.findMany({
        where,
        include: {
          images: { orderBy: { sortOrder: 'asc' }, take: 5 },
          category: true,
          supplier: { select: { id: true, companyName: true, fullName: true, supplierVerified: true, province: true } },
        },
        orderBy,
        skip,
        take,
      }),
      prisma.product.count({ where }),
    ]);

    const totalPages = Math.max(1, Math.ceil(total / limit));
    res.json({
      products,
      total,
      totalPages,
      pagination: { page, limit, total, totalPages },
    });
  } catch (err) {
    res.status(500).json({ error: 'Search failed' });
  }
});

// GET /api/products/sponsored
router.get('/sponsored', async (req, res) => {
  try {
    const products = await prisma.product.findMany({
      where: { isSponsored: true, status: 'approved', isDeleted: false },
      include: {
        images: { orderBy: { sortOrder: 'asc' }, take: 5 },
        category: true,
        supplier: { select: { id: true, companyName: true, fullName: true, supplierVerified: true, province: true } },
      },
      take: 30,
    });
    res.json({ products });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch sponsored products' });
  }
});

// GET /api/products/:id
router.get('/:id', async (req, res) => {
  try {
    const product = await prisma.product.findUnique({
      where: { id: parseInt(req.params.id) },
      include: {
        images: { orderBy: { sortOrder: 'asc' } },
        category: true,
        supplier: { select: { id: true, companyName: true, fullName: true, supplierVerified: true, province: true } },
      },
    });

    if (!product || product.isDeleted) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const relatedProducts = await prisma.product.findMany({
      where: {
        categoryId: product.categoryId,
        id: { not: product.id },
        status: 'approved',
        isDeleted: false,
      },
      include: {
        images: { take: 1 },
        supplier: { select: { id: true, companyName: true, fullName: true, supplierVerified: true, province: true } },
      },
      take: 4,
    });

    res.json({ product, relatedProducts });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch product' });
  }
});

module.exports = router;
