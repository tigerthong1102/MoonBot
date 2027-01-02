// Dodo owns invoice data. Keep addresses and tax IDs out of handoff URLs.
export function invoiceHelp(t,labels={}) {
  return `<details class="invoice-help"><summary>${labels.invoice ?? t('Hóa đơn doanh nghiệp','Business invoice')}</summary>
<p>${labels.b2b ?? t('Tại Dodo, chọn “Mua với tư cách doanh nghiệp”. Nhập tên pháp lý của công ty và mã số thuế hợp lệ để hóa đơn ghi tên công ty. Mua cho cá nhân có thể bỏ qua.',
  'Select “Purchasing as a business” at Dodo checkout. Enter your company’s legal name and a valid tax ID for a company invoice. Skip this for personal purchases.')}</p>
<p><strong>${labels.address ?? t('Địa chỉ thanh toán','Billing address')}</strong> · ${labels.addressHint ?? t('Điền số nhà, đường, số phòng, thành phố, tỉnh hoặc bang, mã bưu chính và quốc gia theo hồ sơ công ty. Kiểm tra email nhận hóa đơn.',
  'Use the street and suite, city, state or province, postal code and country on your company records. Check the receipt email.')}</p>
<details><summary>${labels.taxTitle ?? t('Mã thuế theo quốc gia và số PO','Tax IDs by country and PO numbers')}</summary>
<p><strong>${labels.us ?? t('Hoa Kỳ','United States')}</strong> · ${labels.usa ?? t('Điền bang và mã ZIP. Chỉ nhập EIN của doanh nghiệp nếu Dodo hỗ trợ. EIN không thay thế giấy miễn thuế bán hàng. Không nhập SSN.',
  'Include the state and ZIP code. Use a business EIN only if Dodo accepts it. An EIN does not replace a sales tax exemption certificate. Never enter an SSN.')}</p>
<p>${labels.other ?? t('Nếu được hỗ trợ, dùng mã VAT ở EU và Anh, GST/HST ở Canada, GSTIN ở Ấn Độ hoặc ABN ở Úc.',
  'Where supported, use an EU or UK VAT number, Canadian GST/HST number, Indian GSTIN or Australian ABN.')}</p>
<p>${labels.po ?? t('Có thể thêm số đơn mua hàng (PO) hoặc mã trung tâm chi phí nếu có ô này. Đây là thông tin đối chiếu đơn hàng, có thể không in trên hóa đơn.',
  'If shown, the PO number or cost center is optional. This order reference may not appear on your invoice.')}</p></details>
<p>${labels.missing ?? t('Nếu thiếu ô cần điền, mã thuế bị từ chối hoặc thông tin cũ không sửa được, hãy liên hệ hỗ trợ trước khi trả tiền.',
  'If a field is missing, your ID is rejected or existing details cannot be edited, contact support before paying.')}</p>
</details>`;
}
