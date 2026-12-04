import React from 'react';
import { Table } from 'antd';
import { pdfFileToImage } from '../utils/pdfToImage';
import './PrintTemplate.css';
import { wrapAddress } from '../utils/textUtils';
import logger from '../utils/logger';

interface PrintTemplateProps {
    type: 'invoice' | 'bill' | 'quotation' | 'challan';
    data: any;
    company: any;
    onLetterheadReady?: () => void;
    withLetterhead?: boolean;  // default true; set false to suppress letterhead even if company has one
    /** Scale content to fit more on page (e.g. 0.9 = 90% = more rows fit). 1 = 100%. */
    contentScale?: number;
}

const PrintTemplate: React.FC<PrintTemplateProps> = ({ type, data, company, onLetterheadReady, withLetterhead = true, contentScale = 1 }) => {
    if (!data || !company) return null;

    const formatDate = (dateString: string) => {
        return new Date(dateString).toLocaleDateString('en-GB');
    };

    const getTitle = () => {
        switch (type) {
            case 'invoice': return 'SALES TAX INVOICE';
            case 'bill': return 'BILL';
            case 'quotation': return 'QUOTATION';
            case 'challan': return 'DELIVERY CHALLAN';
            default: return 'DOCUMENT';
        }
    };

    const getNumberLabel = () => {
        switch (type) {
            case 'invoice': return 'Invoice No:';
            case 'bill': return 'Bill #';
            case 'quotation': return 'Quotation No:';
            case 'challan': return 'Challan No:';
            default: return 'No:';
        }
    };

    const getNumber = () => {
        switch (type) {
            case 'invoice':
            case 'bill': return data.invoice_number;
            case 'quotation': return data.quotation_number;
            case 'challan': return data.challan_number;
            default: return '';
        }
    };

    const getDate = () => {
        switch (type) {
            case 'invoice':
            case 'bill': return data.invoice_date;
            case 'quotation': return data.quotation_date;
            case 'challan': return data.challan_date;
            default: return '';
        }
    };

    const [letterheadBase64, setLetterheadBase64] = React.useState<string | null>(null);
    const [letterheadError, setLetterheadError] = React.useState<string | null>(null);
    const [totalPages, setTotalPages] = React.useState<number>(1);
    const templateRef = React.useRef<HTMLDivElement | null>(null);
    const onReadyRef = React.useRef(onLetterheadReady);
    onReadyRef.current = onLetterheadReady;
    // Initialize a ref to capture load start time
    const loadStartRef = React.useRef<number>(0);
    // Track whether onReady has already been signalled so it's never called twice
    const onReadyCalledRef = React.useRef<boolean>(false);
    // Track in-flight load to prevent double-conversion on double-mount
    const loadingRef = React.useRef<boolean>(false);

    // Detect if a path is an image (not PDF)
    const IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'];
    const isImagePath = (p: string) => IMAGE_EXTS.some(ext => p.toLowerCase().endsWith(ext));
    const isPdfPath = (p: string) => p.toLowerCase().endsWith('.pdf');

    React.useEffect(() => {
        logger.info(`Loading letterhead for company ${company?.id}`);
        logger.debug('Letterhead loading effect triggered');
        let cancelled = false;
        onReadyCalledRef.current = false;

        const signalReady = () => {
            if (!onReadyCalledRef.current) {
                onReadyCalledRef.current = true;
                onReadyRef.current?.();
            }
        };

        const loadLetterhead = async () => {
            const lhPath = company?.letterhead_path;
            if (!lhPath || !withLetterhead) {
                // No letterhead — nothing to load, signal ready immediately
                logger.info('No letterhead path provided or withLetterhead disabled');
                setLetterheadBase64(null);
                setLetterheadError(null);
                signalReady();
                return;
            }

            // Prevent a double-mount from launching two concurrent PDF conversions
            if (loadingRef.current) {
                logger.debug('Letterhead load already in progress, skipping duplicate effect run');
                return;
            }
            loadingRef.current = true;

            setLetterheadError(null);
            loadStartRef.current = Date.now();
            logger.info(`Starting letterhead load for path: ${lhPath}`);
            logger.debug('Initiating letterhead load with timeout setup');

            try {
                const timeoutMs = 60000;
                logger.debug(`Letterhead load timeout set to ${timeoutMs}ms`);

                let dataUrlPromise: Promise<string>;

                if (isPdfPath(lhPath)) {
                    // PDF: convert first page to PNG via pdf.js
                    logger.info('Letterhead is a PDF, converting first page to image');
                    dataUrlPromise = pdfFileToImage(lhPath);
                } else if (isImagePath(lhPath)) {
                    // Image: read file directly as data URL via IPC
                    logger.info('Letterhead is an image, reading as Data URL');
                    dataUrlPromise = (async () => {
                        const api = (window as any).electronAPI?.db?.files;
                        if (!api?.readAsDataURL) throw new Error('File API not available');
                        const result = await api.readAsDataURL(lhPath);
                        if (!result?.success || !result?.data) {
                            throw new Error(result?.error || 'Failed to read image file');
                        }
                        return result.data;
                    })();
                } else {
                    // Unknown type — skip, signal ready
                    logger.warn(`Unknown letterhead file type for path: ${lhPath}`);
                    loadingRef.current = false;
                    signalReady();
                    return;
                }

                const timeoutPromise = new Promise<never>((_, reject) =>
                    setTimeout(() => reject(new Error('Letterhead load timed out')), timeoutMs)
                );

                const dataUrl = await Promise.race([dataUrlPromise, timeoutPromise]);

                if (!cancelled) {
                    const duration = Date.now() - loadStartRef.current;
                    logger.info(`Letterhead loaded successfully in ${duration}ms`);
                    setLetterheadBase64(dataUrl);
                    // Signal ready after a frame so the <img> has time to render.
                    // The img's onLoad is kept as a no-op redundancy; we don't rely on
                    // it alone because the browser may skip onLoad if src doesn't change
                    // (e.g., after a double-mount resolving to the same data URL).
                    requestAnimationFrame(() => {
                        if (!cancelled) signalReady();
                    });
                }
            } catch (err: any) {
                if (!cancelled) {
                    logger.error(`Error loading letterhead: ${err instanceof Error ? err.message : String(err)}`);
                    if (err?.message?.includes('timed out')) {
                        logger.warn('Letterhead load timed out after waiting for timeoutMs');
                    }
                    setLetterheadBase64(null);
                    setLetterheadError(err?.message || 'Failed to load letterhead');
                    signalReady();
                }
            } finally {
                loadingRef.current = false;
            }
        };

        loadLetterhead();
        return () => {
            logger.info('Cleaning up letterhead load: cancelling');
            cancelled = true;
            loadingRef.current = false;
        };
    }, [company?.letterhead_path, withLetterhead]);

    React.useEffect(() => {
        const MM_TO_PX = 96 / 25.4;
        const A4_HEIGHT_MM = 297;
        const pageHeightPx = A4_HEIGHT_MM * MM_TO_PX;

        const recomputeTotalPages = () => {
            const el = templateRef.current;
            if (!el) return;
            const measuredHeight = Math.max(el.scrollHeight, el.getBoundingClientRect().height, 1);
            const pages = Math.max(1, Math.ceil(measuredHeight / pageHeightPx));
            setTotalPages(pages);
        };

        const rafId = window.requestAnimationFrame(recomputeTotalPages);
        const timeoutId = window.setTimeout(recomputeTotalPages, 120);
        window.addEventListener('resize', recomputeTotalPages);
        window.addEventListener('beforeprint', recomputeTotalPages);

        return () => {
            window.cancelAnimationFrame(rafId);
            window.clearTimeout(timeoutId);
            window.removeEventListener('resize', recomputeTotalPages);
            window.removeEventListener('beforeprint', recomputeTotalPages);
        };
    }, [type, data, withLetterhead, company?.letterhead_path, letterheadBase64, contentScale]);

    const isInvoice = type === 'invoice';
    const isBill = type === 'bill';

    // GST Invoice columns — with tax columns + HS Code
    const invoiceColumns: any[] = isInvoice ? [
        { title: 'Sr. No.', key: 'index', align: 'center' as const, width: 60, render: (_: any, __: any, index: number) => index + 1 },
        {
            title: 'Item & Description',
            key: 'item_desc',
            render: (_: any, row: any) => (
                <div>
                    <div style={{ fontWeight: 600 }}>{row.item_name || '-'}</div>
                    <div style={{ fontSize: '12px', color: '#666' }}>{row.description || ''}</div>
                </div>
            )
        },
        { title: 'H.S Code', dataIndex: 'hs_code', key: 'hs_code', align: 'center' as const, render: (v: string) => (v != null && String(v).trim() !== '' ? String(v) : '-') },
        { title: 'Qty', dataIndex: 'quantity', key: 'quantity', align: 'center' as const },
        { title: 'Unit Price', dataIndex: 'unit_price', key: 'unit_price', align: 'right' as const, render: (v: number) => (v != null && (v as any) !== '') ? Number(v).toLocaleString() : '-' },
        { title: 'Total Price Excl. Sales Tax', key: 'amount_excl', align: 'right' as const, render: (_: any, row: any) => ((row.quantity || 0) * (row.unit_price || 0)).toLocaleString() },
        { title: 'Sales Tax Amount', dataIndex: 'gst_amount', key: 'gst_amount', align: 'right' as const, render: (_: any, row: any) => (row.gst_amount != null && (row.gst_amount as any) !== '') ? Number(row.gst_amount).toLocaleString() : '0' },
        { title: 'Total Including Sales Tax', dataIndex: 'line_total', key: 'line_total', align: 'right' as const, render: (_: any, row: any) => (row.line_total != null && (row.line_total as any) !== '') ? Number(row.line_total).toLocaleString() : '-' },
    ] : [];

    // Bill columns — simple, no tax, with brand and HS Code
    const billColumns: any[] = isBill ? [
        { title: 'Sr. No.', key: 'index', align: 'center' as const, width: 60, render: (_: any, __: any, index: number) => index + 1 },
        {
            title: 'Item & Description', key: 'item_desc',
            render: (_: any, row: any) => (
                <span style={{ fontWeight: 600 }}>
                    {[row.item_name, row.description].filter(Boolean).join(' ')}
                </span>
            ),
        },
        { title: 'Brand', dataIndex: 'brand', key: 'brand', align: 'center' as const, render: (v: string) => (v != null && String(v).trim() !== '' ? String(v) : '-') },
        { title: 'H.S Code', dataIndex: 'hs_code', key: 'hs_code', align: 'center' as const, render: (v: string) => (v != null && String(v).trim() !== '' ? String(v) : '-') },
        { title: 'Qty', dataIndex: 'quantity', key: 'quantity', align: 'center' as const },
        { title: 'Unit Price', dataIndex: 'unit_price', key: 'unit_price', align: 'right' as const, render: (v: number) => (v != null && (v as any) !== '') ? Number(v).toLocaleString() : '-' },
        { title: 'Total Amount', dataIndex: 'line_total', key: 'line_total', align: 'right' as const, render: (_: any, row: any) => (row.line_total != null && row.line_total !== '') ? Number(row.line_total).toLocaleString() : ((row.quantity || 0) * (row.unit_price || 0)).toLocaleString() },
    ] : [];

    // Quotation / Challan columns
    const columns: any[] = [
        { title: 'Sr.', dataIndex: 'index', key: 'index', width: 40, render: (_: any, __: any, index: number) => index + 1 },
        { title: 'Item', dataIndex: 'item_name', key: 'item_name', width: 150, render: (text: string) => <div style={{ fontWeight: 'bold' }}>{text}</div> },
        { title: 'Description', dataIndex: 'description', key: 'description', width: 250 },
        { title: 'Brand', dataIndex: 'brand', key: 'brand', width: 100, render: (text: string) => (text != null && String(text).trim() !== '' ? text : '-') },
        { title: 'Qty', dataIndex: 'quantity', key: 'quantity', width: 60, align: 'right' as const },
    ];

    if (type !== 'challan' && !isInvoice && !isBill) {
        columns.push(
            { title: 'Unit Price', dataIndex: 'unit_price', key: 'unit_price', width: 90, align: 'right' as const, render: (price: number) => <span>{price?.toLocaleString()}</span> },
            { title: 'Total', key: 'line_total', width: 110, align: 'right' as const, render: (_: any, row: any) => <span>{((Number(row.quantity) || 0) * (Number(row.unit_price) || 0)).toLocaleString()}</span> }
        );
    }
    if (type !== 'challan') {
        columns.push({ title: 'Remarks', dataIndex: 'availability', key: 'remarks', width: 120, render: (v: string) => (v != null && String(v).trim() !== '' ? String(v) : '-') });
    }

    const tableColumns = isInvoice ? invoiceColumns : isBill ? billColumns : columns;

    const useLetterheadLayout = !!company.letterhead_path;
    const showLetterhead = withLetterhead && useLetterheadLayout;
    const scale = contentScale >= 0.5 && contentScale <= 1 ? contentScale : 1;
    const tableScale = scale < 1;

    // Content area width for no-letterhead centering
    const contentAreaW = 180;

    /* Content above table: title + customer/doc details */
    const contentAboveTable = (
        <>
            <div className={`document-title ${isInvoice ? 'document-title-invoice' : ''} ${isBill ? 'document-title-bill' : ''}`}>
                <h2>{getTitle()}</h2>
            </div>
            {/* Content block - same in scaled and non-scaled render */}
            {isInvoice && (
                <div className="inv-header-container">
                    <div className="inv-header-left">
                        <strong>Invoice to:</strong>
                        <p className="customer-name" style={{ marginTop: 5, marginBottom: 2 }}>{data.customer_name}</p>
                        <p className="customer-details" style={{ margin: 0 }}>{wrapAddress(data.customer_address || 'Address not provided')}</p>
                        {data.customer_phone && <p className="customer-contact" style={{ margin: 0 }}>Ph: {data.customer_phone}</p>}
                        {data.customer_gst_number && <p style={{ margin: 0 }}><strong>STRN #</strong> {data.customer_gst_number}</p>}
                        {data.customer_ntn_number && <p style={{ margin: 0 }}><strong>NTN #</strong> {data.customer_ntn_number}</p>}
                    </div>

                    <div className="inv-header-right">
                        <p><strong>Invoice #</strong> <span>{getNumber()}</span></p>
                        <p><strong>Date:</strong> <span>{formatDate(getDate())}</span></p>
                        <p><strong>PO#</strong> <span>{data.dc_po_number || data.po_number || company?.po_number || '-'}</span></p>
                        {data.delivery_challan_number && <p><strong>Ref D/C #</strong> <span>{data.delivery_challan_number}</span></p>}
                        {company.gst_registration_number && (
                            <p><strong>Our STRN #</strong> <span style={{ fontSize: company.gst_registration_number.length > 20 ? '11px' : 'inherit', whiteSpace: 'nowrap' }}>{company.gst_registration_number}</span></p>
                        )}
                        {company.tax_number && <p><strong>Our NTN #</strong> <span>{company.tax_number}</span></p>}
                    </div>
                </div>
            )}
            {isBill && (
                <div className="bill-info-section">
                    <div className="bill-to-block">
                        <p className="bill-to-label">To,</p>
                        <p className="bill-customer-name">{data.customer_name}</p>
                        {data.customer_address != null && String(data.customer_address).trim() !== '' && (
                            <p className="bill-customer-address">{wrapAddress(data.customer_address)}</p>
                        )}
                        {data.customer_gst_number && <p className="bill-customer-details" style={{ margin: 0 }}><strong>Customer STRN #</strong> {data.customer_gst_number}</p>}
                        {data.customer_ntn_number && <p className="bill-customer-details" style={{ margin: 0 }}><strong>Customer NTN #</strong> {data.customer_ntn_number}</p>}
                    </div>
                    <div className="bill-doc-info">
                        <p><strong>{getNumberLabel()}</strong> {getNumber()}</p>
                        <p><strong>Date:</strong>  {formatDate(getDate())}</p>
                        {company.gst_registration_number && (
                            <p><strong>Our STRN #</strong> <span style={{ fontSize: company.gst_registration_number.length > 20 ? '11px' : 'inherit', whiteSpace: 'nowrap' }}>{company.gst_registration_number}</span></p>
                        )}
                        {company.tax_number && <p><strong>Our NTN #</strong> {company.tax_number}</p>}
                        {data.customer_attention_person != null && String(data.customer_attention_person).trim() !== '' && (
                            <p><strong>Ref:</strong>  {data.customer_attention_person}</p>
                        )}
                        {(data.dc_po_number || data.po_number || '') !== '' && (
                            <p><strong>PO No:</strong> {data.dc_po_number || data.po_number}</p>
                        )}
                        {data.delivery_challan_number && (
                            <p><strong>DC No:</strong> {data.delivery_challan_number}</p>
                        )}
                        {data.customer_pr_number != null && String(data.customer_pr_number).trim() !== '' && (
                            <p><strong>PR No:</strong> {data.customer_pr_number}</p>
                        )}
                    </div>
                </div>
            )}
            {!isInvoice && !isBill && (
                <div className="info-section">
                    <div className="bill-to">
                        <strong>To:</strong>
                        <p className="customer-name" style={{ marginTop: 5, marginBottom: 2 }}>{data.customer_name}</p>
                        <p className="customer-details" style={{ margin: 0 }}>{wrapAddress(data.customer_address || 'Address not provided')}</p>
                        {data.customer_phone && <p className="customer-contact" style={{ margin: 0 }}>Ph: {data.customer_phone}</p>}
                        {type === 'quotation' && data.customer_attention_person && (
                            <div style={{ textAlign: 'left', marginTop: 4 }}>
                                <p className="customer-attention" style={{ margin: 0, fontStyle: 'italic' }}>
                                    <strong>Attention:</strong> {data.customer_attention_person}
                                </p>
                            </div>
                        )}
                    </div>
                    <div className="doc-info" style={{ textAlign: 'right', minWidth: '220px' }}>
                        <p><strong style={{ display: 'inline-block', width: '100px' }}>{getNumberLabel()}</strong> <span style={{ display: 'inline-block', width: '120px', textAlign: 'left' }}>{getNumber() || '-'}</span></p>
                        <p><strong style={{ display: 'inline-block', width: '100px' }}>Date:</strong> <span style={{ display: 'inline-block', width: '120px', textAlign: 'left' }}>{getDate() ? formatDate(getDate()) : '-'}</span></p>
                        {type === 'quotation' && (
                            <>
                                {data.expiry_date && <p><strong style={{ display: 'inline-block', width: '100px' }}>Due Date:</strong> <span style={{ display: 'inline-block', width: '120px', textAlign: 'left' }}>{formatDate(data.expiry_date)}</span></p>}
                                <p><strong style={{ display: 'inline-block', width: '100px' }}>Validity:</strong> <span style={{ display: 'inline-block', width: '120px', textAlign: 'left' }}>{data.quotation_validity ? (/^\d+$/.test(String(data.quotation_validity).trim()) ? `${String(data.quotation_validity).trim()} Days` : data.quotation_validity) : '15 Days'}</span></p>
                                <p><strong style={{ display: 'inline-block', width: '100px' }}>PR No:</strong> <span style={{ display: 'inline-block', width: '120px', textAlign: 'left' }}>{data.pr_number || '-'}</span></p>
                            </>
                        )}
                        {type !== 'quotation' && (
                            <>
                                <p><strong style={{ display: 'inline-block', width: '100px' }}>PO No:</strong> <span style={{ display: 'inline-block', width: '120px', textAlign: 'left' }}>{data.po_number || ''}</span></p>
                                {data.delivery_challan_number && (
                                    <p><strong style={{ display: 'inline-block', width: '100px' }}>DC No:</strong> <span style={{ display: 'inline-block', width: '120px', textAlign: 'left' }}>{data.delivery_challan_number}</span></p>
                                )}
                                {data.expiry_date && <p><strong style={{ display: 'inline-block', width: '100px' }}>Valid Until:</strong> <span style={{ display: 'inline-block', width: '120px', textAlign: 'left' }}>{formatDate(data.expiry_date)}</span></p>}
                            </>
                        )}
                        {type === 'challan' && data.customer_salesperson_name && (
                            <p><strong style={{ display: 'inline-block', width: '100px' }}>Sales Person:</strong> <span style={{ display: 'inline-block', width: '120px', textAlign: 'left' }}>{data.customer_salesperson_name}</span></p>
                        )}
                    </div>
                </div>
            )}
            {type === 'quotation' && (
                <div style={{ marginBottom: 16, fontSize: '11pt', fontWeight: 500 }}>
                    Thank you for the inquiry, we are pleased to offer:
                </div>
            )}
        </>
    );

    const tableBlock = (
        <div className={`items-table ${isInvoice ? 'items-table-invoice' : ''} ${isBill ? 'items-table-bill' : ''}`}>
            <Table
                dataSource={data.items}
                columns={tableColumns}
                pagination={false}
                rowKey="id"
                size="small"
                bordered
                tableLayout="auto"
                summary={(pageData) => {
                    if (isInvoice) {
                        let totalQty = 0;
                        let totalUnitPrice = 0;
                        let totalExcl = 0;
                        let totalTax = 0;
                        let totalGrand = 0;

                        (pageData as any[]).forEach(({ quantity, unit_price, gst_amount, line_total }) => {
                            const qty = Number(quantity) || 0;
                            const up = Number(unit_price) || 0;
                            totalQty += qty;
                            totalUnitPrice += up;
                            totalExcl += (qty * up);
                            totalTax += Number(gst_amount) || 0;
                            totalGrand += Number(line_total) || 0;
                        });

                        return (
                            <Table.Summary.Row className="invoice-total-row" style={{ background: '#fafafa', fontWeight: 'bold' }}>
                                <Table.Summary.Cell index={0} colSpan={3} align="right">TOTAL</Table.Summary.Cell>
                                <Table.Summary.Cell index={1} align="center">{totalQty}</Table.Summary.Cell>
                                <Table.Summary.Cell index={2} align="right">{totalUnitPrice.toLocaleString()}</Table.Summary.Cell>
                                <Table.Summary.Cell index={3} align="right">{totalExcl.toLocaleString()}</Table.Summary.Cell>
                                <Table.Summary.Cell index={4} align="right">{totalTax.toLocaleString()}</Table.Summary.Cell>
                                <Table.Summary.Cell index={5} align="right">{totalGrand.toLocaleString()}</Table.Summary.Cell>
                            </Table.Summary.Row>
                        );
                    }

                    if (type === 'challan') {
                        return (
                            <Table.Summary.Row style={{ fontWeight: 'bold', background: '#fafafa' }}>
                                <Table.Summary.Cell index={0} colSpan={4} align="right">Total Quantity:</Table.Summary.Cell>
                                <Table.Summary.Cell index={1} align="right">{data.total_quantity}</Table.Summary.Cell>
                            </Table.Summary.Row>
                        );
                    }

                    if (type === 'quotation') {
                        const isGstQuotation = Boolean(company?.is_gst_enabled || (Number(data.tax_amount) > 0));
                        const subtotalAmount = data.subtotal != null 
                            ? Number(data.subtotal) 
                            : (data.items || []).reduce((sum: number, it: any) => sum + ((Number(it.quantity) || 0) * (Number(it.unit_price) || 0)), 0);
                        const taxAmount = Number(data.tax_amount) > 0 
                            ? Number(data.tax_amount) 
                            : (isGstQuotation ? Math.round(subtotalAmount * 0.18 * 100) / 100 : 0);
                        const grandTotal = isGstQuotation 
                            ? (Number(data.total_amount) > subtotalAmount ? Number(data.total_amount) : Math.round((subtotalAmount + taxAmount) * 100) / 100)
                            : (Number(data.total_amount) || subtotalAmount);

                        return (
                            <>
                                <Table.Summary.Row style={{ background: '#fafafa' }}>
                                    <Table.Summary.Cell index={0} colSpan={6} align="right">Subtotal:</Table.Summary.Cell>
                                    <Table.Summary.Cell index={1} align="right">{subtotalAmount?.toLocaleString()}</Table.Summary.Cell>
                                </Table.Summary.Row>
                                {isGstQuotation && (
                                    <Table.Summary.Row style={{ fontWeight: 'bold', background: '#fafafa' }}>
                                        <Table.Summary.Cell index={0} colSpan={6} align="right">GST 18%:</Table.Summary.Cell>
                                        <Table.Summary.Cell index={1} align="right">{taxAmount?.toLocaleString()}</Table.Summary.Cell>
                                    </Table.Summary.Row>
                                )}
                                <Table.Summary.Row style={{ fontWeight: 'bold', background: '#fafafa' }}>
                                    <Table.Summary.Cell index={0} colSpan={6} align="right">Grand Total ({company.currency || 'PKR'}):</Table.Summary.Cell>
                                    <Table.Summary.Cell index={1} align="right">{grandTotal?.toLocaleString()}</Table.Summary.Cell>
                                </Table.Summary.Row>
                            </>
                        );
                    }
                    return null;
                }}
            />
        </div>
    );

    /* Totals row(s) — only for Bill as it uses a custom table structure */
    const totalsBlock = (
        <>
            {isBill && (
                <table className="bill-totals-table">
                    <tbody>
                        <tr>
                            <td className="bill-total-label">Total Rs.</td>
                            <td className="bill-total-value">{Number(data.total_amount || 0).toLocaleString()}</td>
                        </tr>
                    </tbody>
                </table>
            )}
        </>
    );

    /* Content below table: terms, footer, disclaimer (not scaled) */
    const contentBelowTable = (
        <>
            {isBill && (
                <div className="bill-totals-section">
                    {!showLetterhead && (
                        <div className="dc-footer" style={{ marginTop: 24, paddingBottom: 20 }}>
                            <div className="dc-stamp-box">
                                <div className="dc-stamp-line" />
                                <p>Stamp/Signature</p>
                            </div>
                            <div className="dc-signature-box">
                                <div className="dc-stamp-line" />
                                <p>Customer Signature</p>
                            </div>
                        </div>
                    )}

                    <div className="bill-footer-thanks">
                        <p>Thanks for your business</p>
                        <p className="bill-footer-company"><strong>{company.name}</strong></p>
                        {company.phone && <p>{company.phone}</p>}
                    </div>
                </div>
            )}
            {isInvoice && !showLetterhead && (
                <div className="dc-footer" style={{ marginTop: 40, paddingBottom: 20 }}>
                    <div className="dc-stamp-box">
                        <div className="dc-stamp-line" />
                        <p>Stamp/Signature</p>
                    </div>
                    <div className="dc-signature-box">
                        <div className="dc-stamp-line" />
                        <p>Customer Signature</p>
                    </div>
                </div>
            )}
            {type === 'quotation' && (
                <div style={{ marginTop: '8px' }}>
                    {data.terms_and_conditions != null && String(data.terms_and_conditions).trim() !== '' && (() => {
                        let terms: string[] = [];
                        try { const arr = JSON.parse(data.terms_and_conditions); terms = Array.isArray(arr) ? arr : []; } catch { terms = [String(data.terms_and_conditions)]; }
                        terms = terms.filter((t: string) => t?.trim());
                        if (!terms.length) return null;
                        return (
                            <div className="bill-terms quotation-terms">
                                <p className="bill-terms-heading"><span style={{ borderBottom: '1px solid black' }}>Terms &amp; Conditions:</span></p>
                                <ul style={{ margin: '2px 0 0 16px', padding: 0, fontSize: '10pt', lineHeight: 1.35, listStyleType: 'disc' }}>
                                    {terms.map((t: string, i: number) => {
                                        const isBold = t.startsWith('**') && t.endsWith('**');
                                        const text = isBold ? t.slice(2, -2) : t;
                                        return <li key={i} style={isBold ? { fontWeight: 700 } : undefined}>{text}</li>;
                                    })}
                                </ul>
                            </div>
                        );
                    })()}
                    <div className="quotation-personalized-footer" style={{ marginTop: '8px', fontSize: '11px', lineHeight: 1.3 }}>
                        <p style={{ margin: '0 0 3px 0' }}>Thanks,</p>
                        <p style={{ margin: '0 0 3px 0' }}>Best Regards,</p>
                        <p style={{ margin: 0 }}><strong>{data.customer_salesperson_name || data.person_name || 'Sales Department'}</strong></p>
                        <p style={{ margin: 0 }}>{company.name}</p>
                        {company.phone && <p style={{ margin: 0 }}>{company.phone}</p>}
                    </div>

                    {!showLetterhead && (
                        <div className="dc-footer" style={{ marginTop: 24, paddingBottom: 16 }}>
                            <div className="dc-stamp-box">
                                <div className="dc-stamp-line" />
                                <p>Stamp/Signature</p>
                            </div>
                            <div className="dc-signature-box">
                                <div className="dc-stamp-line" />
                                <p>Customer Signature</p>
                            </div>
                        </div>
                    )}
                </div>
            )}
            {type === 'challan' && (
                <div className="dc-confirmation-block" style={{ marginTop: '20px' }}>
                    <div style={{ fontSize: '11pt', marginBottom: '20px' }}>
                        <p>We confirm that above items are received in good order and sound condition</p>
                    </div>
                    {/* Signatures for DC */}
                    {!showLetterhead && (
                        <div className="dc-footer" style={{ marginTop: 24, paddingBottom: 20 }}>
                            <div className="dc-stamp-box">
                                <div className="dc-stamp-line" />
                                <p>Stamp/Signature</p>
                            </div>
                            <div className="dc-signature-box">
                                <div className="dc-stamp-line" />
                                <p>Customer Signature</p>
                            </div>
                        </div>
                    )}
                    <div style={{ textAlign: 'left', marginTop: '40px', fontSize: '12px' }}>
                        <p style={{ margin: 0 }}>Thanks,</p>
                        <p style={{ marginTop: '4px' }}><strong>From {company.name}</strong></p>
                    </div>
                </div>
            )}

            {showLetterhead && (
                <p style={{ marginTop: 6, textAlign: 'center', fontSize: '8pt', color: '#888', fontStyle: 'italic' }}>
                    This is a computer-generated {type} and is valid without a physical signature.
                </p>
            )}
        </>
    );

    const isQuotation = type === 'quotation';

    const tableSection = tableScale ? (
        <div className="print-table-scale-wrapper" style={{ zoom: scale }}>
            {tableBlock}
            {totalsBlock}
            {isQuotation && contentBelowTable}
        </div>
    ) : (
        <>
            {tableBlock}
            {totalsBlock}
            {isQuotation && contentBelowTable}
        </>
    );

    const documentContent = (
        <>
            {contentAboveTable}
            {tableSection}
            {!isQuotation && contentBelowTable}
        </>
    );

    const template = (
        <div ref={templateRef} className={`print-template ${useLetterheadLayout ? 'has-letterhead' : ''}`}>
            {/* Letterhead: header strip (top) + footer strip (bottom) — never scaled; footer stays at extreme bottom */}
            {showLetterhead && (
                <>
                    {letterheadBase64 ? (
                        <>
                            {/* Top strip — shows only the header portion of the letterhead */}
                            <img
                                className="letterhead-bg lh-header"
                                src={letterheadBase64}
                                alt="Letterhead header"
                                onLoad={() => {
                                    const duration = Date.now() - loadStartRef.current;
                                    logger.info(`Letterhead header image onLoad after ${duration}ms`);
                                    onReadyRef.current?.();
                                }}
                                onError={() => {
                                    logger.error('Failed to display letterhead header image');
                                    setLetterheadError('Failed to display letterhead image');
                                    setLetterheadBase64(null);
                                    onReadyRef.current?.();
                                }}
                            />
                            {/* Bottom strip — shows only the footer portion of the letterhead */}
                            <img
                                className="letterhead-bg lh-footer"
                                src={letterheadBase64}
                                alt="Letterhead footer"
                            />
                        </>
                    ) : letterheadError ? (
                        <div className="letterhead-error">⚠️ {letterheadError}</div>
                    ) : (
                        <div className="letterhead-loading">⏳ Loading letterhead...</div>
                    )}
                </>
            )}

            {/* No letterhead fallback — shown when no letterhead set OR user chose without */}
            {/* For quotations without letterhead: skip company details, only show doc content */}
            {/* Document content: details above/below table stay fixed; only the table is scaled when scale < 100% */}
            <div className="page-number-footer">
                <span className="page-count-current" />
                <span>/</span>
                <span className="page-count-total">{totalPages}</span>
            </div>
            <div className="print-content">
                {useLetterheadLayout ? (
                    <table className="print-layout-table">
                        <thead>
                            <tr><td><div className="lh-header-spacer" /></td></tr>
                        </thead>
                        <tbody>
                            <tr>
                                <td>
                                    {documentContent}
                                </td>
                            </tr>
                        </tbody>
                        <tfoot>
                            <tr><td><div className="lh-footer-spacer" /></td></tr>
                        </tfoot>
                    </table>
                ) : (
                    <div
                        className="print-content-scaled-wrapper"
                        style={{ width: `${contentAreaW}mm` }}
                    >
                        {documentContent}
                    </div>
                )}
            </div>
        </div>
    );

    return template;
};

export default PrintTemplate;
