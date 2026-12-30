package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.core.ZaloRequest
import java.text.Normalizer

internal data class ZaloItemDraft(
    val name: String = "", val price: String = "", val stock: String = "", val unit: String = "",
)

@Composable
internal fun ZaloProductFields(vi: Boolean, item: ZaloItemDraft, enabled: Boolean,
                               update: (ZaloItemDraft) -> Unit, save: (ZaloRequest.Add) -> Unit) {
    fun tr(local: String, en: String) = if (vi) local else en
    val units = listOf("", "cái", "suất", "phần", "hộp", "kg", "lít", "m", "ly", "chai", "bộ", "gói", "cuốn", "quyển", "lần", "túi", "vé", "cành", "bó")
    val names = listOf("Default", "Item", "Portion", "Serving", "Box", "kg", "Liter", "m", "Glass", "Bottle", "Set", "Pack", "Roll", "Book", "Session", "Bag", "Ticket", "Stem", "Bunch")
    fun unit(i: Int) = if (!vi) names[i] else units[i].ifEmpty { "Mặc định" }
    var expanded by remember { mutableStateOf(false) }
    val price = item.price.toLongOrNull() ?: 0
    val name = Normalizer.normalize(item.name.trim(), Normalizer.Form.NFC)
    val measured = item.unit in listOf("kg", "lít", "m")
    val number = item.stock.replace(',', '.')
    val qty = number.toDoubleOrNull() ?: 0.0
    val valid = name.matches(Regex("[\\p{L}0-9][\\p{L}0-9 .'-]{0,47}")) && price in 1L..1_000_000_000L &&
        number.matches(Regex(if (measured) "[0-9]+(?:\\.[0-9]{1,3})?" else "[0-9]+")) && qty > 0 && qty <= 100_000
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(item.name, { update(item.copy(name = it)) }, label = { Text(tr("Tên mặt hàng", "Item name")) }, singleLine = true)
        Box {
            TextButton(onClick = { expanded = true }) { Text(tr("Đơn vị", "Unit") + " · " + unit(units.indexOf(item.unit))) }
            DropdownMenu(expanded, { expanded = false }) {
                units.indices.forEach { i ->
                    DropdownMenuItem(text = { Text(unit(i)) }, onClick = { update(item.copy(unit = units[i])); expanded = false })
                }
            }
        }
        OutlinedTextField(item.price, { update(item.copy(price = it)) }, label = { Text(tr("Đơn giá (₫)", "Unit price (₫)")) },
            singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
        OutlinedTextField(item.stock, { update(item.copy(stock = it)) }, label = { Text(tr("Số lượng có thể bán", "Available quantity")) },
            singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
        Button(onClick = { save(ZaloRequest.Add(name, price, qty, item.unit)) }, enabled = enabled && valid) {
            Text(tr("Lưu mặt hàng", "Save item"))
        }
    }
}
