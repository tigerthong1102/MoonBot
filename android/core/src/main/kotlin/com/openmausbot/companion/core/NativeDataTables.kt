// Modified for StartupBot.
package com.openmausbot.companion.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

fun mayReadNativeData(connection: Connection?): Boolean = connection != null && !connection.pairedWithServer && mayReadAppsDashboard(connection)

data class NativeDataScope(val connectionId: String, val clientEpoch: Long, val streamEpoch: Long, val botId: String)
object NativeDataPolicy {
    const val MAX_BYTES = 128L * 1024
    private val bot = Regex("[A-Za-z0-9_-]{1,128}")
    private val ref = Regex("[A-Za-z0-9_-]{43}")
    private val label = Regex("[\\p{L}\\p{N}_][\\p{L}\\p{M}\\p{N}_ -]{0,79}")
    private val control = Regex("[\\p{Cc}\\p{Cf}\\p{Cs}]")
    fun botId(value: String) = bot.matches(value)
    fun tableRef(value: String) = ref.matches(value)
    fun name(value: String) = label.matches(value)
    fun cell(value: String) = value.codePointCount(0, value.length) <= 96 && !control.containsMatchIn(value)
}
@Serializable enum class NativeDataColumnType {
    @SerialName("text") Text, @SerialName("integer") Integer, @SerialName("decimal") Decimal,
    @SerialName("number") Number, @SerialName("boolean") Boolean, @SerialName("date") Date, @SerialName("datetime") DateTime,
}
@Serializable data class NativeDataColumn(val name: String, val type: NativeDataColumnType)
@Serializable data class NativeDataTable(val ref: String, val name: String, val columns: List<NativeDataColumn>, val partialColumns: Boolean) {
    fun valid() = NativeDataPolicy.tableRef(ref) && NativeDataPolicy.name(name) && columns.size in 1..12 &&
        columns.all { NativeDataPolicy.name(it.name) } && columns.map { it.name }.distinct().size == columns.size
}
@Serializable data class NativeDataSummary(val botId: String, val tables: List<NativeDataTable>, val limited: Boolean) {
    fun valid(bot: String) = botId == bot && tables.size <= 64 && tables.all { it.valid() } &&
        tables.map { it.ref }.distinct().size == tables.size && tables.map { it.name }.distinct().size == tables.size
}
@Serializable data class NativeDataCell(val text: String?, val omitted: Boolean) {
    fun valid() = if (omitted) text == null else text?.let(NativeDataPolicy::cell) ?: true
}
@Serializable data class NativeDataPreview(val botId: String, val table: NativeDataTable, val rows: List<List<NativeDataCell>>, val moreRows: Boolean) {
    fun valid(bot: String, selected: NativeDataTable) = botId == bot && table == selected && selected.valid() && rows.size <= 20 &&
        rows.all { row -> row.size == table.columns.size && row.all { it.valid() } }
}
