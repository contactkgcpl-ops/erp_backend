import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Starting comprehensive ERP database seeding...');

  // 1. Company
  const company = await prisma.company.upsert({
    where: { code: 'APEX' },
    update: {},
    create: {
      name: 'Apex Manufacturing & Trading Pvt. Ltd.',
      code: 'APEX',
      taxNumber: '27AAACA1234A1Z5',
      panNumber: 'AAACA1234A',
      email: 'info@apexmfg.com',
      phone: '+91 22 2847 9000',
      website: 'https://apexmfg.com',
      currency: 'INR',
      address: 'Plot 42, MIDC Industrial Area, Andheri East',
      city: 'Mumbai',
      state: 'Maharashtra',
      pincode: '400093',
      country: 'India',
      financialYearStart: 4
    }
  });

  console.log(`✅ Company created: ${company.name} (${company.code})`);

  // 2. Branches
  const mainBranch = await prisma.branch.upsert({
    where: { companyId_code: { companyId: company.id, code: 'HQ-MUM' } },
    update: {},
    create: {
      companyId: company.id,
      name: 'Mumbai Corporate Office & Warehouse',
      code: 'HQ-MUM',
      address: 'Plot 42, MIDC Industrial Area, Andheri East, Mumbai',
      state: 'Maharashtra',
      phone: '+91 22 2847 9001',
      isMainBranch: true
    }
  });

  const plantBranch = await prisma.branch.upsert({
    where: { companyId_code: { companyId: company.id, code: 'PLANT-PUN' } },
    update: {},
    create: {
      companyId: company.id,
      name: 'Pune Manufacturing Plant',
      code: 'PLANT-PUN',
      address: 'Chakan Industrial Phase II, Pune',
      state: 'Maharashtra',
      phone: '+91 20 6711 4400',
      isMainBranch: false
    }
  });

  // 3. Departments
  const deptNames = [
    { name: 'Executive Management', code: 'MGMT' },
    { name: 'Sales & Business Development', code: 'SALES' },
    { name: 'Procurement & Supply Chain', code: 'PURCHASE' },
    { name: 'Warehouse & Inventory Control', code: 'STORE' },
    { name: 'Manufacturing & Production', code: 'PROD' },
    { name: 'Quality Assurance & Control', code: 'QC' },
    { name: 'Finance & Accounts', code: 'FIN' },
    { name: 'Human Resources', code: 'HR' }
  ];

  const departments: Record<string, string> = {};
  for (const d of deptNames) {
    const dept = await prisma.department.upsert({
      where: { companyId_code: { companyId: company.id, code: d.code } },
      update: {},
      create: {
        companyId: company.id,
        name: d.name,
        code: d.code
      }
    });
    departments[d.code] = dept.id;
  }

  // 4. Permissions
  const modules = [
    'DASHBOARD', 'CRM', 'SALES', 'PURCHASE', 'INVENTORY',
    'PRODUCTION', 'ORDERS', 'DISPATCH', 'FINANCE', 'HR',
    'REPORTS', 'SETTINGS'
  ];
  const actions = ['VIEW', 'CREATE', 'EDIT', 'DELETE', 'APPROVE', 'EXPORT', 'PRINT'];

  const permissionRecords = [];
  for (const m of modules) {
    for (const a of actions) {
      const p = await prisma.permission.upsert({
        where: { module_action: { module: m, action: a } },
        update: {},
        create: {
          module: m,
          action: a,
          description: `Can ${a.toLowerCase()} in ${m.toLowerCase()}`
        }
      });
      permissionRecords.push(p);
    }
  }

  // 5. Roles
  const rolesData = [
    { name: 'Super Administrator', code: 'SUPER_ADMIN', desc: 'Full system privileges', isSystem: true },
    { name: 'Administrator', code: 'ADMIN', desc: 'General administrative privileges', isSystem: true },
    { name: 'Sales Manager', code: 'SALES_MANAGER', desc: 'Leads, Quotations, Orders, Invoices', isSystem: false },
    { name: 'Purchase Manager', code: 'PURCHASE_MANAGER', desc: 'Suppliers, PR, PO, GRN approval', isSystem: false },
    { name: 'Store / Warehouse Manager', code: 'STORE_MANAGER', desc: 'Inventory, Stock, Batches, Dispatches', isSystem: false },
    { name: 'Production Manager', code: 'PRODUCTION_MANAGER', desc: 'BOM, Production Planning & Execution', isSystem: false },
    { name: 'Accountant', code: 'ACCOUNTANT', desc: 'Finance, Journal Entries, Ledger, Taxes', isSystem: false },
    { name: 'HR Manager', code: 'HR_MANAGER', desc: 'Employee, Attendance, Payroll', isSystem: false },
    { name: 'Viewer', code: 'VIEWER', desc: 'Read-only access across modules', isSystem: false }
  ];

  const roles: Record<string, string> = {};
  for (const r of rolesData) {
    const role = await prisma.role.upsert({
      where: { companyId_code: { companyId: company.id, code: r.code } },
      update: {},
      create: {
        companyId: company.id,
        name: r.name,
        code: r.code,
        description: r.desc,
        isSystem: r.isSystem
      }
    });
    roles[r.code] = role.id;

    // Attach permissions
    if (r.code === 'SUPER_ADMIN') {
      for (const p of permissionRecords) {
        await prisma.rolePermission.upsert({
          where: { roleId_permissionId: { roleId: role.id, permissionId: p.id } },
          update: {},
          create: { roleId: role.id, permissionId: p.id }
        });
      }
    } else if (r.code === 'SALES_MANAGER') {
      const salesPerms = permissionRecords.filter(p => ['DASHBOARD', 'CRM', 'SALES', 'ORDERS', 'REPORTS'].includes(p.module));
      for (const p of salesPerms) {
        await prisma.rolePermission.upsert({
          where: { roleId_permissionId: { roleId: role.id, permissionId: p.id } },
          update: {},
          create: { roleId: role.id, permissionId: p.id }
        });
      }
    } else if (r.code === 'STORE_MANAGER') {
      const storePerms = permissionRecords.filter(p => ['DASHBOARD', 'INVENTORY', 'DISPATCH', 'PURCHASE'].includes(p.module));
      for (const p of storePerms) {
        await prisma.rolePermission.upsert({
          where: { roleId_permissionId: { roleId: role.id, permissionId: p.id } },
          update: {},
          create: { roleId: role.id, permissionId: p.id }
        });
      }
    } else if (r.code === 'PRODUCTION_MANAGER') {
      const prodPerms = permissionRecords.filter(p => ['DASHBOARD', 'PRODUCTION', 'INVENTORY', 'ORDERS'].includes(p.module));
      for (const p of prodPerms) {
        await prisma.rolePermission.upsert({
          where: { roleId_permissionId: { roleId: role.id, permissionId: p.id } },
          update: {},
          create: { roleId: role.id, permissionId: p.id }
        });
      }
    } else if (r.code === 'ACCOUNTANT') {
      const finPerms = permissionRecords.filter(p => ['DASHBOARD', 'FINANCE', 'SALES', 'PURCHASE', 'REPORTS'].includes(p.module));
      for (const p of finPerms) {
        await prisma.rolePermission.upsert({
          where: { roleId_permissionId: { roleId: role.id, permissionId: p.id } },
          update: {},
          create: { roleId: role.id, permissionId: p.id }
        });
      }
    }
  }

  // 6. Optional Initial Super Admin (ONLY via explicit env vars during automated setup; otherwise configured securely on first login screen)
  let adminUser = await prisma.user.findFirst({ where: { companyId: company.id } });
  if (!adminUser && process.env.SETUP_ADMIN_EMAIL && process.env.SETUP_ADMIN_PASSWORD) {
    const adminHash = await bcrypt.hash(process.env.SETUP_ADMIN_PASSWORD, 12);
    adminUser = await prisma.user.create({
      data: {
        companyId: company.id,
        branchId: mainBranch.id,
        email: process.env.SETUP_ADMIN_EMAIL.toLowerCase().trim(),
        passwordHash: adminHash,
        firstName: process.env.SETUP_ADMIN_FIRST_NAME || 'System',
        lastName: process.env.SETUP_ADMIN_LAST_NAME || 'Administrator',
        userRoles: {
          create: [{ roleId: roles['SUPER_ADMIN'] }]
        }
      }
    });
    console.log(`✅ Initial Super Admin created for ${adminUser.email}`);
  } else if (!adminUser) {
    console.log('ℹ️  No users pre-seeded. Complete First-Time Super Admin Setup on the Login screen.');
  }

  // 7. Warehouses
  const whMum = await prisma.warehouse.upsert({
    where: { companyId_code: { companyId: company.id, code: 'WH-MUM' } },
    update: {},
    create: {
      companyId: company.id,
      branchId: mainBranch.id,
      name: 'Central Warehouse Mumbai',
      code: 'WH-MUM',
      address: 'Unit 1-4, MIDC Logistics Hub, Andheri East',
      isDefault: true
    }
  });

  const whPun = await prisma.warehouse.upsert({
    where: { companyId_code: { companyId: company.id, code: 'WH-PUN' } },
    update: {},
    create: {
      companyId: company.id,
      branchId: plantBranch.id,
      name: 'Plant Raw Material & FG Store Pune',
      code: 'WH-PUN',
      address: 'Chakan Industrial Area, Phase II, Pune',
      isDefault: false
    }
  });

  // 8. Item Categories
  const catRaw = await prisma.itemCategory.upsert({
    where: { companyId_code: { companyId: company.id, code: 'CAT-RAW' } },
    update: {},
    create: { companyId: company.id, name: 'Raw Materials', code: 'CAT-RAW', description: 'Metals, sheets, rods, chemicals' }
  });

  const catPkg = await prisma.itemCategory.upsert({
    where: { companyId_code: { companyId: company.id, code: 'CAT-PKG' } },
    update: {},
    create: { companyId: company.id, name: 'Packaging Materials', code: 'CAT-PKG', description: 'Corrugated boxes, bubble wrap' }
  });

  const catFG = await prisma.itemCategory.upsert({
    where: { companyId_code: { companyId: company.id, code: 'CAT-FG' } },
    update: {},
    create: { companyId: company.id, name: 'Finished Goods', code: 'CAT-FG', description: 'Manufactured enclosures, control panels' }
  });

  // 9. Items / SKUs
  const itemSteel = await prisma.item.upsert({
    where: { companyId_itemCode: { companyId: company.id, itemCode: 'RM-STL-001' } },
    update: {},
    create: {
      companyId: company.id,
      itemCode: 'RM-STL-001',
      name: 'Cold Rolled Steel Sheet 2mm (CRCA)',
      itemType: 'RAW_MATERIAL',
      categoryId: catRaw.id,
      unit: 'KG',
      hsnCode: '7209',
      gstRate: 18,
      purchasePrice: 65,
      sellingPrice: 0,
      standardCost: 65,
      minStockLevel: 500,
      reorderPoint: 1000,
      barcode: '890123456701'
    }
  });

  const itemAlu = await prisma.item.upsert({
    where: { companyId_itemCode: { companyId: company.id, itemCode: 'RM-ALU-002' } },
    update: {},
    create: {
      companyId: company.id,
      itemCode: 'RM-ALU-002',
      name: 'Aluminium Extrusion Rod 10mm',
      itemType: 'RAW_MATERIAL',
      categoryId: catRaw.id,
      unit: 'KG',
      hsnCode: '7604',
      gstRate: 18,
      purchasePrice: 195,
      sellingPrice: 0,
      standardCost: 195,
      minStockLevel: 200,
      reorderPoint: 400,
      barcode: '890123456702'
    }
  });

  const itemPaint = await prisma.item.upsert({
    where: { companyId_itemCode: { companyId: company.id, itemCode: 'RM-COAT-003' } },
    update: {},
    create: {
      companyId: company.id,
      itemCode: 'RM-COAT-003',
      name: 'Pure Polyester Powder Coat RAL7035',
      itemType: 'RAW_MATERIAL',
      categoryId: catRaw.id,
      unit: 'KG',
      hsnCode: '3208',
      gstRate: 18,
      purchasePrice: 310,
      sellingPrice: 0,
      standardCost: 310,
      minStockLevel: 50,
      reorderPoint: 100,
      barcode: '890123456703'
    }
  });

  const itemBox = await prisma.item.upsert({
    where: { companyId_itemCode: { companyId: company.id, itemCode: 'PKG-BOX-001' } },
    update: {},
    create: {
      companyId: company.id,
      itemCode: 'PKG-BOX-001',
      name: 'Heavy Duty 5-Ply Corrugated Box',
      itemType: 'PACKAGING',
      categoryId: catPkg.id,
      unit: 'NOS',
      hsnCode: '4819',
      gstRate: 12,
      purchasePrice: 42,
      sellingPrice: 0,
      standardCost: 42,
      minStockLevel: 100,
      reorderPoint: 200,
      barcode: '890123456704'
    }
  });

  const itemFGBox = await prisma.item.upsert({
    where: { companyId_itemCode: { companyId: company.id, itemCode: 'FG-ENC-100' } },
    update: {},
    create: {
      companyId: company.id,
      itemCode: 'FG-ENC-100',
      name: 'Modular IP65 Electrical Enclosure 500x300x200',
      itemType: 'FINISHED_GOODS',
      categoryId: catFG.id,
      unit: 'NOS',
      hsnCode: '8538',
      gstRate: 18,
      purchasePrice: 0,
      sellingPrice: 2450,
      standardCost: 1180,
      minStockLevel: 25,
      reorderPoint: 50,
      barcode: '890123456705'
    }
  });

  const itemFGPanel = await prisma.item.upsert({
    where: { companyId_itemCode: { companyId: company.id, itemCode: 'FG-PNL-200' } },
    update: {},
    create: {
      companyId: company.id,
      itemCode: 'FG-PNL-200',
      name: 'Heavy Industrial Control Panel Frame 800x600',
      itemType: 'FINISHED_GOODS',
      categoryId: catFG.id,
      unit: 'NOS',
      hsnCode: '8538',
      gstRate: 18,
      purchasePrice: 0,
      sellingPrice: 4950,
      standardCost: 2350,
      minStockLevel: 15,
      reorderPoint: 30,
      barcode: '890123456706'
    }
  });

  // 10. Initial Stock Batches & Ledger
  const batchSteel = await prisma.stockBatch.upsert({
    where: {
      companyId_itemId_warehouseId_batchNumber: {
        companyId: company.id,
        itemId: itemSteel.id,
        warehouseId: whPun.id,
        batchNumber: 'BATCH-STL-2026-001'
      }
    },
    update: {},
    create: {
      companyId: company.id,
      itemId: itemSteel.id,
      warehouseId: whPun.id,
      batchNumber: 'BATCH-STL-2026-001',
      quantity: 4500,
      costPerUnit: 65,
      manufacturingDate: new Date('2026-04-01')
    }
  });

  await prisma.stockBatch.upsert({
    where: {
      companyId_itemId_warehouseId_batchNumber: {
        companyId: company.id,
        itemId: itemAlu.id,
        warehouseId: whPun.id,
        batchNumber: 'BATCH-ALU-2026-001'
      }
    },
    update: {},
    create: {
      companyId: company.id,
      itemId: itemAlu.id,
      warehouseId: whPun.id,
      batchNumber: 'BATCH-ALU-2026-001',
      quantity: 1200,
      costPerUnit: 195,
      manufacturingDate: new Date('2026-04-01')
    }
  });

  await prisma.stockBatch.upsert({
    where: {
      companyId_itemId_warehouseId_batchNumber: {
        companyId: company.id,
        itemId: itemPaint.id,
        warehouseId: whPun.id,
        batchNumber: 'BATCH-PNT-2026-001'
      }
    },
    update: {},
    create: {
      companyId: company.id,
      itemId: itemPaint.id,
      warehouseId: whPun.id,
      batchNumber: 'BATCH-PNT-2026-001',
      quantity: 350,
      costPerUnit: 310,
      manufacturingDate: new Date('2026-04-01')
    }
  });

  await prisma.stockBatch.upsert({
    where: {
      companyId_itemId_warehouseId_batchNumber: {
        companyId: company.id,
        itemId: itemBox.id,
        warehouseId: whMum.id,
        batchNumber: 'BATCH-BOX-2026-001'
      }
    },
    update: {},
    create: {
      companyId: company.id,
      itemId: itemBox.id,
      warehouseId: whMum.id,
      batchNumber: 'BATCH-BOX-2026-001',
      quantity: 800,
      costPerUnit: 42,
      manufacturingDate: new Date('2026-04-01')
    }
  });

  await prisma.stockBatch.upsert({
    where: {
      companyId_itemId_warehouseId_batchNumber: {
        companyId: company.id,
        itemId: itemFGBox.id,
        warehouseId: whMum.id,
        batchNumber: 'BATCH-FG-ENC-001'
      }
    },
    update: {},
    create: {
      companyId: company.id,
      itemId: itemFGBox.id,
      warehouseId: whMum.id,
      batchNumber: 'BATCH-FG-ENC-001',
      quantity: 65,
      costPerUnit: 1180,
      manufacturingDate: new Date('2026-04-15')
    }
  });

  // 11. Bill of Materials (BOM)
  const bomEnclosure = await prisma.bOM.upsert({
    where: { bomCode: 'BOM-ENC-100-V1' },
    update: {},
    create: {
      companyId: company.id,
      bomCode: 'BOM-ENC-100-V1',
      name: 'Standard BOM for IP65 Enclosure Box',
      finishedItemId: itemFGBox.id,
      version: 'v1.0',
      yieldQuantity: 1,
      unit: 'NOS',
      standardCost: 1180,
      items: {
        create: [
          { rawItemId: itemSteel.id, quantity: 12.5, unit: 'KG', wastagePercent: 3, standardCost: 812.5 },
          { rawItemId: itemPaint.id, quantity: 0.8, unit: 'KG', wastagePercent: 5, standardCost: 248 },
          { rawItemId: itemBox.id, quantity: 1, unit: 'NOS', wastagePercent: 0, standardCost: 42 }
        ]
      }
    }
  });

  // 12. Suppliers
  await prisma.supplier.upsert({
    where: { companyId_supplierCode: { companyId: company.id, supplierCode: 'SUP-TAT-001' } },
    update: {},
    create: {
      companyId: company.id,
      supplierCode: 'SUP-TAT-001',
      name: 'Tata Steel Tubes & Sheets Ltd',
      contactPerson: 'Suresh Singhania',
      phone: '+91 22 6665 8282',
      email: 'sales@tatasteel.com',
      gstin: '27AAACT2727Q1ZW',
      pan: 'AAACT2727Q',
      address: 'Bombay House, 24 Homi Mody Street, Fort, Mumbai',
      state: 'Maharashtra',
      paymentTerms: 'NET_30',
      bankName: 'State Bank of India',
      bankAccountNumber: '109823487123',
      bankIfsc: 'SBIN0000300'
    }
  });

  await prisma.supplier.upsert({
    where: { companyId_supplierCode: { companyId: company.id, supplierCode: 'SUP-HIN-002' } },
    update: {},
    create: {
      companyId: company.id,
      supplierCode: 'SUP-HIN-002',
      name: 'Hindalco Industries Ltd',
      contactPerson: 'Prakash Nair',
      phone: '+91 22 6662 6666',
      email: 'orders@hindalco.adityabirla.com',
      gstin: '27AAACH0098P1ZS',
      pan: 'AAACH0098P',
      address: 'Century Bhavan, Dr. Annie Besant Road, Worli, Mumbai',
      state: 'Maharashtra',
      paymentTerms: 'NET_30',
      bankName: 'HDFC Bank',
      bankAccountNumber: '50200021389471',
      bankIfsc: 'HDFC0000060'
    }
  });

  // 13. Customers
  const custLT = await prisma.customer.upsert({
    where: { companyId_customerCode: { companyId: company.id, customerCode: 'CUST-LT-001' } },
    update: {},
    create: {
      companyId: company.id,
      customerCode: 'CUST-LT-001',
      name: 'Larsen & Toubro Heavy Engineering Ltd',
      contactPerson: 'Sunil Deshmukh',
      gstin: '27AAACL0149A1Z9',
      email: 'sdeshmukh@larsentoubro.com',
      phone: '+91 22 6752 5656',
      billingAddress: 'L&T House, Ballard Estate, Mumbai',
      shippingAddress: 'L&T Manufacturing Complex, Gate 5, Powai, Mumbai',
      city: 'Mumbai',
      state: 'Maharashtra',
      pincode: '400072',
      paymentTerms: 'NET_30',
      category: 'OEM',
      currentBalance: 320000
    }
  });

  const custBEL = await prisma.customer.upsert({
    where: { companyId_customerCode: { companyId: company.id, customerCode: 'CUST-BEL-002' } },
    update: {},
    create: {
      companyId: company.id,
      customerCode: 'CUST-BEL-002',
      name: 'Bharat Electronics Ltd',
      contactPerson: 'Anjali Raman',
      gstin: '29AAACB1944A1ZK',
      email: 'procurement@bel.co.in',
      phone: '+91 80 2503 9300',
      billingAddress: 'Outer Ring Road, Nagavara, Bangalore',
      shippingAddress: 'BEL Complex, Jalahalli, Bangalore',
      city: 'Bangalore',
      state: 'Karnataka',
      pincode: '560013',
      paymentTerms: 'NET_45',
      category: 'OEM',
      currentBalance: 0
    }
  });

  // 14. CRM Leads & Follow-ups
  const sampleLead = await prisma.lead.upsert({
    where: { leadNumber: 'LEAD/26-27/0001' },
    update: {},
    create: {
      companyId: company.id,
      leadNumber: 'LEAD/26-27/0001',
      companyName: 'Schneider Electric India Pvt Ltd',
      contactPerson: 'Rohan Sen',
      mobile: '+91 98334 55667',
      email: 'rohan.sen@se.com',
      source: 'EXHIBITION',
      status: 'PROPOSAL_SENT',
      priority: 'HIGH',
      requirementDetails: 'Requires 500 custom IP65 enclosures for upcoming solar plant project in Gujarat.',
      assignedToId: adminUser?.id || null,
      notes: 'Requires 500 custom IP65 enclosures for upcoming solar plant project in Gujarat.'
    }
  });

  if (adminUser) {
    await prisma.leadFollowUp.upsert({
      where: { followUpNumber: 'FU/26-27/0001' },
      update: {},
      create: {
        companyId: company.id,
        followUpNumber: 'FU/26-27/0001',
        leadId: sampleLead.id,
        scheduledDate: new Date(),
        scheduledTime: '11:00',
        followUpType: 'MEETING',
        assignedToId: adminUser.id,
        status: 'COMPLETED',
        notes: 'Discussed technical drawings and sheet metal gauge specifications. Sample to be sent by next week.',
        discussionSummary: 'Technical drawings aligned; sample dispatch scheduled.'
      }
    });
  }

  // 15. Chart of Accounts (Finance & GL)
  const coaData = [
    { code: '1010', name: 'Cash in Hand', type: 'ASSET', cat: 'CASH', balance: 45000 },
    { code: '1020', name: 'HDFC Bank Operating Account', type: 'ASSET', cat: 'BANK', balance: 3450000 },
    { code: '1030', name: 'Accounts Receivable (Trade Debtors)', type: 'ASSET', cat: 'RECEIVABLE', balance: 850000 },
    { code: '1040', name: 'Inventory Asset Account', type: 'ASSET', cat: 'INVENTORY', balance: 520000 },
    { code: '2010', name: 'Accounts Payable (Trade Creditors)', type: 'LIABILITY', cat: 'PAYABLE', balance: 420000 },
    { code: '2020', name: 'GST Output Liability (CGST+SGST+IGST)', type: 'LIABILITY', cat: 'TAX', balance: 95000 },
    { code: '3010', name: 'Shareholder Capital', type: 'EQUITY', cat: 'FIXED_ASSET', balance: 3500000 },
    { code: '4010', name: 'Finished Goods Sales Revenue', type: 'REVENUE', cat: 'SALES', balance: 4200000 },
    { code: '5010', name: 'Direct Material Purchases', type: 'EXPENSE', cat: 'DIRECT_EXPENSE', balance: 1800000 },
    { code: '5020', name: 'Factory Power & Utilities', type: 'EXPENSE', cat: 'DIRECT_EXPENSE', balance: 125000 },
    { code: '5030', name: 'Staff Salaries & Wages', type: 'EXPENSE', cat: 'INDIRECT_EXPENSE', balance: 450000 }
  ];

  for (const acc of coaData) {
    await prisma.account.upsert({
      where: { companyId_accountCode: { companyId: company.id, accountCode: acc.code } },
      update: {},
      create: {
        companyId: company.id,
        accountCode: acc.code,
        name: acc.name,
        accountType: acc.type,
        category: acc.cat,
        currentBalance: acc.balance
      }
    });
  }

  // 16. Employees & HR
  const empVikram = await prisma.employee.upsert({
    where: { companyId_employeeCode: { companyId: company.id, employeeCode: 'EMP-001' } },
    update: {},
    create: {
      companyId: company.id,
      employeeCode: 'EMP-001',
      firstName: 'Vikram',
      lastName: 'Mehta',
      email: 'sales@erp.com',
      phone: '+91 98200 23456',
      departmentId: departments['SALES'],
      designation: 'Sales Director',
      joiningDate: new Date('2022-01-15'),
      basicSalary: 85000,
      hra: 34000,
      conveyance: 5000,
      allowances: 16000
    }
  });

  const empArun = await prisma.employee.upsert({
    where: { companyId_employeeCode: { companyId: company.id, employeeCode: 'EMP-002' } },
    update: {},
    create: {
      companyId: company.id,
      employeeCode: 'EMP-002',
      firstName: 'Arun',
      lastName: 'Kulkarni',
      email: 'production@erp.com',
      phone: '+91 98200 45678',
      departmentId: departments['PROD'],
      designation: 'Plant Head & Production Manager',
      joiningDate: new Date('2021-06-01'),
      basicSalary: 95000,
      hra: 38000,
      conveyance: 5000,
      allowances: 22000
    }
  });

  // Seed sample attendance
  await prisma.attendance.upsert({
    where: { employeeId_date: { employeeId: empVikram.id, date: new Date('2026-10-31') } },
    update: {},
    create: {
      employeeId: empVikram.id,
      date: new Date('2026-10-31'),
      checkIn: new Date('2026-10-31T09:15:00Z'),
      checkOut: new Date('2026-10-31T18:30:00Z'),
      status: 'PRESENT'
    }
  });

  await prisma.attendance.upsert({
    where: { employeeId_date: { employeeId: empArun.id, date: new Date('2026-10-31') } },
    update: {},
    create: {
      employeeId: empArun.id,
      date: new Date('2026-10-31'),
      checkIn: new Date('2026-10-31T08:50:00Z'),
      checkOut: new Date('2026-10-31T18:00:00Z'),
      status: 'PRESENT'
    }
  });

  console.log('🎉 Enterprise ERP Seed completed successfully!');
}

main()
  .catch((e) => {
    console.error('❌ Seeding error:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

