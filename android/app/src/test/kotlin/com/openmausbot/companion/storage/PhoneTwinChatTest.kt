package com.openmausbot.companion.storage

import java.io.File
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.SQLiteMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@SQLiteMode(SQLiteMode.Mode.NATIVE)
class PhoneTwinChatTest {
    @Test fun arabicAndPersianQuestionsCanBeTaughtAndRecalled() {
        PhoneTwinChat(File(temp.root,"punctuation.db")).use { chat ->
            for (q in listOf("ما السعر","قیمت چقدر است")) {
                val id=chat.send(q+"؟")
                assertTrue(chat.page().entries.last().canAnswer)
                chat.approve(chat.send("19 USD",id),true)
                assertEquals("19 USD",chat.approvedAnswer(q))
                assertTrue(chat.memory.recall("twin",q,true).isEmpty())
            }
        }
    }

    @Test fun exactLessonSurvivesSpellingVariantsAndWithholdsConflicts() {
        val path = File(temp.root, "plans.db")
        PhoneTwinChat(path).use { chat ->
            chat.approve(chat.send("Q: Gói Pro giá bao nhiêu?\nA: 299"),true)
            chat.send(java.text.Normalizer.normalize("GÓI   PRO giá bao nhiêu",java.text.Normalizer.Form.NFD))
            assertEquals("299",chat.page().entries.last().recalled)
            assertEquals("299",chat.approvedAnswer("GÓI PRO GIÁ BAO NHIÊU！"))
            chat.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","old","document","Gói Pro giá 199"))
            chat.importLessons("older", listOf("Gói Pro giá bao nhiêu！" to "199"))
        }
        PhoneTwinChat(path).use { chat ->
            val prompt = "Gói Pro giá bao nhiêu?"
            chat.send(prompt)
            assertNull(chat.page().entries.last().recalled)
            assertNull(chat.approvedAnswer(prompt))
            assertTrue(chat.memory.recall("twin",prompt).isEmpty())
            assertTrue(chat.memory.recall("twin",prompt,true).isEmpty())
            assertEquals(0,org.json.JSONObject(chat.exportLessons()).getJSONArray("lessons").length())
            chat.withdrawImport(chat.importedSources().single().first)
            assertEquals("299",chat.page().entries.last().recalled)
        }
    }

    @Test fun rateTermsDoNotSubstituteAnUnrelatedPeriod() {
        PhoneTwinChat(File(temp.root,"period.db")).use { chat ->
            val rates=listOf("Plan A 19 USD per month","Plan A 199 USD per year","Gói A 190.000đ/tháng","Gói A 1.900.000đ/năm")
            for (text in rates) chat.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin",text.replace("/","-"),"document",text))
            assertEquals(rates[0],chat.memory.recall("twin","compare plan a monthly vs plan b yearly").single().text)
            val queries=listOf("Plan A monthly?", "Plan A annual fees?", "Gói A giá mỗi tháng?", "Gói A giá theo năm?")
            for ((i,q) in queries.withIndex()) assertEquals(rates[i],chat.memory.recall("twin",q).single().text)
        }
    }

    @Test fun quotesStayWithTheirPlanAndTeamSize() {
        PhoneTwinChat(File(temp.root,"seats.db")).use { chat ->
            val rates=listOf("Plan A for 5 users costs 90 USD per month","Plan A for 10 users costs 170 USD per month",
                "Model C 88 USD each month","Gói D giá 99.000đ một tháng","Gói E giá 999.000đ một năm")
            for (text in rates) chat.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin",text,"document",text))
            fun hits(q:String)=chat.memory.recall("twin",q).map { it.text }
            assertEquals(listOf(rates[0]),hits("How much is plan a monthly for 5 users?"))
            assertEquals(listOf(rates[1]),hits("Plan A per month for 10 seats?"))
            assertTrue(hits("Plan A for 7 users?").isEmpty())
            assertEquals(rates.take(3).toSet(),hits("Plan A and Model C per month in USD?").toSet())
            assertEquals(listOf(rates[3]),hits("Gói D giá 1 tháng?"))
            assertTrue(hits("Gói D giá mỗi năm?").isEmpty())
            assertTrue(hits("Gói E giá một tháng?").isEmpty())
            val revised="Plan A 105 USD monthly for 5 users"
            for (text in listOf(revised,"Plan B launched a year ago. It costs $19 monthly.","Plan C annual_fee 100","Acme 26 USD monthly")) {
                chat.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin",text,"document",text))
            }
            assertEquals(revised,hits("Plan A per month for 5 users?").first())
            assertTrue(hits("Plan B annual fee?").isEmpty())
            assertTrue(hits("Plan C monthly?").isEmpty())
            assertTrue(hits("What is the monthly price for Nam?").isEmpty())
        }
    }

    @Test fun comparisonRejectsSwappedQuantitiesAndUnrelatedFees() {
        PhoneTwinChat(File(temp.root,"compare.db")).use { chat ->
            val rates=listOf("Plan A for 10 seats 40 USD per month","Plan B for 5 seats 50 USD per month",
                "Plan A for 5 seats 99 USD per month, Plan B for 10 seats 88 USD per month",
                "Plan C costs 20 USD per user per month","Plan C activation fee for 5 seats 90 USD",
                "Atlas月額 1000円","Nova月額 3000円","Gói D 80 USD/tháng từ tháng 1 năm nay")
            for ((i,text) in rates.withIndex()) chat.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","item$i","document",text))
            fun hits(q:String)=chat.memory.recall("twin",q).map { it.text }
            assertEquals(rates.take(2).toSet(),hits("Plan A for 10 users vs Plan B for 5 seats monthly?").toSet())
            assertEquals(rates.take(2).toSet(),hits("Price for 10 users on Plan A vs 5 users on Plan B?").toSet())
            assertEquals(listOf(rates[3]),hits("Plan C per month for 5 seats?"))
            assertEquals(listOf(rates[5]),hits("Atlas月額?"))
            assertTrue(hits("Gói D giá mỗi năm?").isEmpty())
            assertTrue(hits("How much is plan a monthly in aud?").isEmpty())
        }
    }

    @Test fun qualifiedQuotesAndCompleteThaiSubjects() {
        PhoneTwinChat(File(temp.root,"qualified.db")).use { chat ->
            val records=listOf("Plan C activation fee for 5 seats 90 USD","Acme 2026 Plan A $10/mo or $100/yr","Nova 2024 Plan A $20/mo",
                "Plan D\n5 seats $90\nPlan E\n10 seats $150","ขนมปลา 50","เชียงใหม่ $80","ภูเก็ต $99",
                "Gói A cho 10 người dùng","Gói B cho 5 người dùng","Gói B cho 10 người dùng","Gói A cho 5 người dùng")
            for ((i,text) in records.withIndex()) chat.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","quote$i","document",text))
            fun hits(q:String)=chat.memory.recall("twin",q).map { it.text }
            assertTrue(hits("How much is Plan C monthly for 5 users?").isEmpty())
            assertEquals(listOf(records[1]),hits("Acme 2026 Plan A monthly?"))
            assertTrue(hits("Plan D for 10 users?").isEmpty())
            assertEquals(listOf(records[3]),hits("Plan E for 10 users?"))
            assertTrue(hits("ราคาขนมปังเท่าไร?").isEmpty())
            assertEquals(listOf(records[4]),hits("ราคาขนมปลาเท่าไร?"))
            assertEquals(records.slice(5..6).toSet(),hits("เชียงใหม่ vs ภูเก็ต").toSet())
            assertEquals(records.slice(7..8).toSet(),hits("So sánh 10 người dùng gói A với 5 người dùng gói B").toSet())
        }
    }

    @Test fun pricesAreScopedToOneOfferAndSubject() {
        PhoneTwinChat(File(temp.root,"sheet.db")).use { chat ->
            val records=listOf("Plan A $9/mo per user","Plan A 5 seats $100/yr; Plan B $20/mo",
                "Plan C, 5 seats $90\nPlan D, 10 seats $150","Plan E 5 seats $49, 10 seats $89",
                "Plan F costs $15 every month","ขนมปัง 10 USD","ขนมปลา 15 USD","ລາຄາກາເຟ 20000","ລາຄາຊາ 10000")
            for ((i,text) in records.withIndex()) chat.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","quote$i","document",text))
            fun hits(q:String)=chat.memory.recall("twin",q).map { it.text }
            assertEquals(listOf(records[0]),hits("Plan A for 5 seats monthly?"))
            assertEquals(listOf(records[1]),hits("Plan B monthly?"))
            assertEquals(listOf(records[2]),hits("Plan D for 10 seats?"))
            assertEquals(listOf(records[3]),hits("Plan E for 10 seats?"))
            assertEquals(listOf(records[4]),hits("Plan F monthly?"))
            assertEquals(listOf(records[5]),hits("ราคาขนมปัง USD?"))
            assertEquals(listOf(records[5]),hits("ราคาของขนมปังเท่าไร?"))
            assertEquals(listOf(records[6]),hits("ราคาขนมปลา USD?"))
            assertEquals(listOf(records[7]),hits("ລາຄາກາເຟ"))
            assertTrue(hits("Plan D for 5 seats?").isEmpty())
        }
        PhoneTwinChat(File(temp.root,"generic.db")).use { chat ->
            for (text in listOf("Price $15/mo","Monthly planning meeting")) chat.memory.add("twin",
                com.openmausbot.companion.core.DeviceSource("twin","test","document",text))
            assertEquals(listOf("Price $15/mo"),chat.memory.recall("twin","What is the monthly price?").map { it.text })
        }
    }

    @Test fun sheetHeadingAndCompoundRecipients() {
        PhoneTwinChat(File(temp.root,"sheet.db")).use { chat ->
            val sheet="Monthly prices:\n"+(1..160).joinToString("") { "Plan $it $"+(it+9)+"\n" }
            fun save(name:String,text:String)=chat.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin",name,"document",text))
            fun hits(q:String)=chat.memory.recall("twin",q).map { it.text }
            save("Prices",sheet)
            assertEquals(listOf("Monthly prices:\nPlan 150 $159"),hits("Plan 150 monthly price?"))
            assertTrue(hits("Plan 150 yearly price?").isEmpty())
            for ((index,currencyHeader) in listOf("Prices in EUR:","Currency: EUR","All prices are in EUR.","Currency=EUR").withIndex()) {
                PhoneTwinChat(File(temp.root,"priced-$index.db")).use { other ->
                    val prefix="Prices in USD:\n"
                    val newer="$currencyHeader\nAnnual prices:\nPlan 180 $199"
                    other.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","Rates","document",prefix+sheet+newer))
                    fun prices(q:String)=other.memory.recall("twin",q).map { it.text }
                    assertEquals(listOf(prefix+"Monthly prices:\nPlan 1 $10"),prices("Plan 1 monthly in USD?"))
                    assertEquals(listOf(prefix+"Monthly prices:\nPlan 150 $159"),prices("Plan 150 monthly in USD?"))
                    assertTrue(prices("Plan 150 monthly in EUR?").isEmpty())
                    assertEquals(listOf(newer),prices("Plan 180 yearly in EUR?"))
                    assertTrue(prices("Plan 180 yearly in USD?").isEmpty())
                }
            }
            PhoneTwinChat(File(temp.root,"rows.db")).use { other ->
                val rows="Prices in USD:\n"+(1..260).joinToString("") { (if (it==91) "Currency=EUR\n" else "")+"Plan $it $"+(it+9)+" monthly\n" }
                other.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","Rows","document",rows))
                for ((n,code) in listOf(90 to "USD",91 to "EUR",250 to "EUR")) {
                    val expected=(if (n==90) "Prices in USD:\n" else "Currency=EUR\n")+"Plan $n $"+(n+9)+" monthly"
                    assertEquals(listOf(expected),other.memory.recall("twin","Plan $n monthly in $code?").map { it.text })
                }
            }
            for ((rule,valid,invalid) in listOf(Triple("For Acme only","for Acme","for Beta"),Triple("Valid in 2026","in 2026","in 2025"),Triple("Up to 5 seats","for 5 seats","for 7 seats"))) {
                PhoneTwinChat(File(temp.root,"scope-$rule.db")).use { other ->
                    val prefix="Prices in USD:\n$rule\n"
                    val rows=(1..160).joinToString("") { "Plan $it $"+(it+9)+" monthly\n" }
                    other.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","Scoped","document",prefix+rows))
                    for (n in listOf(1,150)) {
                        assertTrue(other.memory.recall("twin","Plan $n monthly $invalid?").isEmpty())
                        assertEquals(listOf(prefix+"Plan $n $"+(n+9)+" monthly"),other.memory.recall("twin","Plan $n monthly $valid?").map { it.text })
                    }
                }
            }
            val client="Prices in USD:\nFor Acme only\nMonthly prices:\nPlan A $10\n"
            val reset="Currency: USD\nMonthly prices:\nFor Acme only\nPlan A $10\nCurrency: EUR\nFor Beta only\n"
            val unheaded="Plan A $10 monthly\nbilled in EUR\nPlan B $20 monthly\nYearly prices:\n"
            val dates="Monthly prices:\nAll prices valid in 2025 only\nCurrency: USD\nPlan A $10\nCurrency: EUR\nPlan B $20"
            val padding=(1..160).joinToString("") { "Plan $it $"+(it+9)+"\n" }
            val bounded="Prices in USD:\nBetween 5 and 10 seats\nAll prices exclude VAT.\nPlan A $10 monthly\n"+padding
            val splitCurrency=(1..80).joinToString("") { "Plan $it $"+(it+9)+"\n" }+
                "Yearly prices:\nbilled in USD\nPlan C $99\nMonthly prices:\nFor Acme only\nPlan A $10\nCurrency: EUR\nFor Beta only\n"+
                (101..260).joinToString("") { "Plan $it $"+(it+9)+"\n" }+"Plan B $20"
            val yearlyEUR="Prices in USD:\nMonthly prices:\n"+(1..77).joinToString("") { "Plan $it $"+(it+9)+"\n" }+
                "Yearly prices:\nbilled in EUR\n"+(78..277).joinToString("") { "Plan $it $"+(it+9)+"\n" }
            for ((n,example) in listOf(
                listOf(client+"Yearly prices:\nPrices in EUR:\nFor Beta only\nPlan B $99","Plan B yearly for Beta?","Plan B yearly for Acme?","For Beta only"),
                listOf(client+"Prices in EUR:\nFor Beta only\nPlan B $20 monthly\n"+padding,"Plan B monthly for Beta?","Plan B monthly for Acme?","For Beta only"),
                listOf(reset+"Plan B $20","Plan B monthly for Beta?","Plan B monthly for Acme?","For Beta only"),
                listOf(reset+padding+"Plan B $20","Plan B monthly for Beta?","Plan B monthly for Acme?","For Beta only"),
                listOf("For Acme only\n"+unheaded+padding,"Plan A monthly in EUR for Acme?","Plan A monthly in EUR for Beta?","For Acme only"),
                listOf("For Beta only\n"+unheaded+padding,"Plan A monthly in EUR for Beta?","Plan A monthly in EUR for Acme?","For Beta only"),
                listOf(unheaded+padding,"Plan B?","Plan B monthly in EUR?","Plan B $20 monthly"),
                listOf(unheaded+padding,"Plan A monthly in EUR?","Plan A monthly in USD?","billed in EUR"),
                listOf("Monthly prices:\nAll prices valid in 2025 only\nPlan A $10\nCurrency: EUR\n"+padding+"Plan B $20","Plan B monthly in 2025?","Plan B monthly in 2026?","2025 only"),
                listOf(dates,"Plan B monthly in 2025?","Plan B monthly in 2026?","2025 only"),
                listOf(bounded,"Plan A monthly for 7 seats?","Plan A monthly for 12 seats?","Between 5 and 10 seats"),
                listOf(bounded,"Does Plan A include VAT?","Plan A monthly for 4 seats?","All prices exclude VAT."),
                listOf(splitCurrency,"Plan B monthly for Beta?","Plan B monthly for Acme?","For Beta only"),
                listOf(splitCurrency.replace("For Acme only","Valid in 2025 only"),"Plan B monthly in 2026 for Beta?","Plan B monthly for Acme?","For Beta only"),
                listOf(yearlyEUR,"Plan 250 yearly in EUR?","Plan 250 yearly in USD?","billed in EUR"),
            ).withIndex()) {
                PhoneTwinChat(File(temp.root,"sections-$n.db")).use { sections ->
                    val (body,yes,no,required)=example
                    sections.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","Rates","document",body))
                    val passages = sections.memory.recall("twin",yes)
                    assertEquals(1,passages.size,"section $n, $yes")
                    assertTrue(passages.single().text.contains(required),"section $n, $yes")
                    assertTrue(sections.memory.recall("twin",no).isEmpty())
                }
            }
            PhoneTwinChat(File(temp.root,"tiers.db")).use { other ->
                val scope="Prices in USD:\nFor Acme only\n"
                val monthly="Monthly prices:\nPlan A $10 monthly\n"
                val yearly="Yearly prices:\n"+(1..160).joinToString("") { "Plan $it $"+(it+9)+"\n" }
                val terms="Invoices are delivered electronically to the subscription owner.\n".repeat(21)
                other.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","Tiers","document",scope+monthly+yearly))
                other.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","Notes","document",scope+terms+"Plan Z $12 monthly"))
                for ((q,expected) in listOf("Plan A monthly" to monthly.trim(),"Plan 150 yearly" to "Yearly prices:\nPlan 150 $159","Plan Z monthly" to "Plan Z $12 monthly")) {
                    assertTrue(other.memory.recall("twin","$q for Beta?").isEmpty())
                    assertEquals(listOf(scope+expected),other.memory.recall("twin","$q for Acme?").map { it.text })
                }
                val nextSection="Prices in EUR:\nFor Beta only\nYearly prices:\nPlan B $99"
                other.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","Sections","document",scope+monthly+nextSection+"\n"+yearly))
                assertEquals(listOf(nextSection),other.memory.recall("twin","Plan B yearly for Beta?").map { it.text })
            }
            val discounts="Prices in USD:\n"+(1..50).joinToString("") { "Region $it discount available.\n" }
            for ((intro,question,required) in listOf(
                Triple("Monthly prices:\nCurrency: USD\nSetup fee: $49.\nNo refunds.\n","Plan A setup fee?","Setup fee: $49.\nNo refunds."),
                Triple(discounts,"Plan A monthly?","Plan A $10 monthly"),
                Triple(discounts.replace("Prices in USD:\n","Prices in USD:\nSetup fee: $49 before discount.\nNo refunds on discount purchases.\n"),"Does Plan A allow refunds?","Setup fee: $49 before discount.\nNo refunds on discount purchases."),
                Triple(discounts,"Plan B?","Plan B $20 monthly"),
                Triple(discounts.replace(" available.",": $5 off."),"Plan B monthly?","Plan B $20 monthly"),
                Triple(discounts.replace(" available.",": $5 off.").replace("Region 1 ","Setup fee: $49. No refunds.\nRegion 1 "),"Plan A refunds?","Setup fee: $49. No refunds."),
            )) {
                PhoneTwinChat(File(temp.root,"fees-"+question.hashCode()+".db")).use { billing ->
                    val body=intro+"Plan A $10 monthly\nPlan B $20 monthly\n"+padding
                    billing.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","Rates","document",body))
                    assertTrue(billing.memory.recall("twin",question).first().text.contains(required),question)
                }
            }
            PhoneTwinChat(File(temp.root,"compare.db")).use { other ->
                val comparisonSheet=(1..200).joinToString("") { "Plan $it $10 monthly\n"+(if (it==49) "billed in EUR\n" else "") }
                other.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","Compare","document",comparisonSheet))
                val quotes=other.memory.recall("twin","Plan 48 vs Plan 49 monthly?").joinToString("\n") { it.text }
                assertTrue(quotes.contains("Plan 48 $10 monthly\nPlan 49 $10 monthly\nbilled in EUR"))
            }
            PhoneTwinChat(File(temp.root,"edge.db")).use { other ->
                val boundary=(1..200).joinToString("") { "Plan $it $10 monthly\n"+(if (it==60) "billed in EUR\n" else "") }
                other.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","Boundary","document",boundary))
                for (n in listOf(60,61,160)) assertEquals(n!=60,other.memory.recall("twin","Plan $n monthly in EUR?").isEmpty())
            }
            val extended="Monthly prices:\n"+(1..220).joinToString("") { "Plan $it $"+(it+9)+"\n"+(if (it==151) "for Acme only\n" else "") }
            PhoneTwinChat(File(temp.root,"extended.db")).use { other ->
                other.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","Sheet","document",extended))
                assertTrue(other.memory.recall("twin","Plan 151 monthly for Beta?").isEmpty())
                assertEquals("Monthly prices:\nPlan 151 $160\nfor Acme only",other.memory.recall("twin","Plan 151 monthly for Acme?").single().text)
            }
            PhoneTwinChat(File(temp.root,"qualified.db")).use { other ->
                val prefix="Monthly prices:\nfor Acme Inc only\n"
                val rows=(1..220).joinToString("") { "Plan $it\n$"+(it+9)+"\n" }
                other.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","Sheet","document",prefix+rows))
                for (n in listOf(1,150,220)) {
                    assertTrue(other.memory.recall("twin","Plan $n monthly for Beta?").isEmpty())
                    assertEquals(prefix+"Plan $n\n$"+(n+9),other.memory.recall("twin","Plan $n monthly for Acme Inc?").single().text)
                }
            }
            val usd="Plan A for Acme Inc USD 10 monthly"
            save("USD",usd)
            assertEquals(listOf(usd),hits("Plan A monthly for Acme Inc in USD?"))
            assertTrue(hits("Plan A monthly for Acme in USD?").isEmpty())
            val compact="Plan B for Acme Inc USD10 monthly"
            save("Joined",compact)
            assertEquals(listOf(compact),hits("Plan B monthly for Acme Inc in USD?"))
            assertTrue(hits("Plan B monthly for Acme Inc in EUR?").isEmpty())
            val terms="Monthly prices:\n2026 only\n10-20 seats\nCurrency: USD\nPlan C\n$10"
            save("Terms",terms)
            for (condition in listOf("in 2026","for 15 users","in USD")) {
                assertEquals(listOf(terms),hits("Plan C monthly $condition?"))
            }
            for (condition in listOf("in 2025","for 25 users","in EUR")) {
                assertTrue(hits("Plan C monthly $condition?").isEmpty())
            }
            val lead="Monthly prices:\nCurrency: USD\nPlan 1 $10\n"
            save("Split",lead+" ".repeat(1195-lead.length)+"Plan 750\n$759\nPlan 751 $760")
            assertEquals(listOf("Monthly prices:\nCurrency: USD\nPlan 750\n$759"),hits("Plan 750 monthly in USD?"))
            assertTrue(hits("Plan 750 yearly in USD?").isEmpty())
            assertTrue(hits("Plan 75 monthly in USD?").isEmpty())
            for ((source,positive,negative) in listOf(
                Triple("Plan W monthly (10 USD)","Plan W monthly in USD?","Plan W yearly in USD?"),
                Triple("Plan X 10 USD/5 seats monthly","Plan X monthly in USD?","Plan X monthly in EUR?"),
                Triple("Prices in USD:\nPlan Y £20 monthly","Plan Y monthly in GBP?","Plan Y monthly in USD?"),
                Triple("Prices in USD:\nPlan Z $10 monthly (no € payments)","Plan Z monthly in USD?","Plan Z monthly in EUR?"),
                Triple("Plan 601 $10 monthly for all 2025 renewals","Plan 601 monthly in 2025?","Plan 601 monthly in 2027?"),
                Triple("Both Plan 602 and Plan 603 include monthly reports.","Does Plan 602 include monthly reports?","Does Plan 602 include monthly backups?"),
                Triple("Features:\nBoth Plan 604 and Plan 605 include monthly reports.","Does Plan 604 include monthly reports?","Does Plan 604 include monthly backups?"),
                Triple("Plan 606 includes email. Both Plan 606 and Plan 607 include monthly reports.","Does Plan 606 include monthly reports?","Does Plan 606 include monthly backups?"),
                Triple("Plan 610 $10 monthly, Currency: USD\nPlan 611 $20 monthly, Currency: EUR","Plan 611 monthly in EUR?","Plan 611 monthly in USD?"),
                Triple("Prices in USD:\nPlan 612 10 EUR/month / 120/year","Plan 612 yearly in USD?","Plan 612 yearly in EUR?"),
                Triple("Prices in JPY:\nPlan 613 ¥100 monthly","Plan 613 monthly in JPY?","Plan 613 monthly in USD?"),
                Triple("Plan 614 ₦100 monthly","Plan 614 monthly in NGN?","Plan 614 monthly in EUR?"),
                Triple("10 USD for Plan/615 monthly","Plan 615 monthly in USD?","Plan 615 monthly in EUR?"),
                Triple("Plan 616 ALL 1999 monthly","Plan 616 monthly in 2026?","Plan 616 yearly?"),
                Triple("Both Plan 617 and Plan 618 include chat. Only the latter includes monthly reports.","Does Plan 618 include monthly reports?","Does Plan 617 include monthly reports?"),
                Triple("Support costs 10 EUR monthly. Both Plan 801 and Plan 802 cost 99 USD/year.","Plan 801 yearly in USD?","Plan 801 monthly in EUR?"),
                Triple("Both Plan 803 and Plan 804 cost $10 monthly. Both are for Acme only.","Plan 803 monthly for Acme?","Plan 803 monthly for Beta?"),
                Triple("Both Plan 805 and Plan 806 cost $10 monthly. Both are valid in 2025.","Plan 805 monthly in 2025?","Plan 805 monthly in 2026?"),
                Triple("Both Plan 807 and Plan 808 cost $10 monthly. Both support up to 5 users.","Plan 807 monthly for 5 users?","Plan 807 monthly for 6 users?"),
                Triple("Plan 809 and Plan 810 cost 19 USD pr. måned.","Plan 809 monthly in USD?","Plan 809 yearly in USD?"),
                Triple("Plan 811 and Plan 812 cost 19 USD pr. år.","Plan 811 yearly in USD?","Plan 811 monthly in USD?"),
                Triple("Both Plan 813 and Plan 814\ninclude monthly reports.","Does Plan 813 include monthly reports?","Does Plan 813 include monthly backups?"),
                Triple("Both Plan 815 and Plan 816\u00a0include monthly reports.","Does Plan 815 include monthly reports?","Does Plan 815 include yearly reports?"),
                Triple("Plan 701 10 USD/5 seats monthly (free trial)","Plan 701 monthly in USD for 5 seats?","Plan 701 yearly in USD for 5 seats?"),
                Triple("Plan 962 10 USD/5 seats monthly with a 14-day free trial","Plan 962 monthly in USD for 5 seats?","Plan 962 yearly in USD for 5 seats?"),
                Triple("Prices in USD:\nPlan 702 ₨100/month","Plan 702 monthly?","Plan 702 monthly in USD?"),
                Triple("Prices in USD:\nPlan 703 $10 monthly (no ¥ payments)","Plan 703 monthly in USD?","Plan 703 monthly in JPY?"),
                Triple("PLAN 704 $10 MONTHLY FOR ALL 2025 RENEWALS","Plan 704 monthly in 2025?","Plan 704 monthly in 2027?"),
                Triple("PLAN 963 $10 FOR ALL 2025 MONTHLY RENEWALS","Plan 963 monthly in 2025?","Plan 963 monthly in 2027?"),
                Triple("Plan 705 costs $10 monthly.","Plan 705 monthly?","I'm on Plan 705. Does it include monthly reports?"),
                Triple("Plan 901 5 seats 10 USD monthly / 10 seats 99 EUR annually","Plan 901 monthly in USD for 5 seats?","Plan 901 monthly in EUR for 5 seats?"),
                Triple("Plan 961 5 seats 10 USD monthly / 10 seats (save now) 99 EUR annually","Plan 961 monthly in USD for 5 seats?","Plan 961 monthly in EUR for 5 seats?"),
                Triple("Plan 964 5 seats 10 USD monthly / 10 seats (save 10%) 99 EUR annually","Plan 964 monthly in USD for 5 seats?","Plan 964 monthly in EUR for 5 seats?"),
                Triple("Plan 965 5 seats 10 USD monthly / 10 seats free in 2025 only","Plan 965 monthly in USD for 5 seats in 2026?","Plan 965 monthly in USD for 10 seats?"),
                Triple("Plan 970 10 USD/5 seats monthly (annual renewal)","Plan 970 monthly in USD for 5 seats?","Plan 970 yearly in USD for 5 seats?"),
                Triple("Plan 971 10 USD/5 seats monthly with free support","Plan 971 monthly in USD for 5 seats?","Plan 971 monthly in USD for 10 seats?"),
                Triple("Plan 972 10 USD/5 users monthly including free setup","Plan 972 monthly in USD for 5 users?","Plan 972 yearly in USD for 5 users?"),
                Triple("Plan 973 5 seats 10 USD monthly / 10 seats (promo) free in 2025 only","Plan 973 monthly in USD for 5 seats in 2026?","Plan 973 monthly in USD for 10 seats?"),
                Triple("Plan 974 5 seats 10 USD monthly / 10 seats 99 EUR yearly with free onboarding","Plan 974 yearly in EUR for 10 seats?","Plan 974 monthly in USD for 10 seats?"),
                Triple("Plan 966 5 users 10 USD monthly / 10 users free","Plan 966 monthly in USD for 5 users?","Plan 966 monthly in USD for 10 users?"),
                Triple("PLAN 967 $10 FOR ALL 2025 ANNUAL CONTRACTS","Plan 967 price in 2025?","Plan 967 price in 2026?"),
                Triple("Subscribe to Plan 968 for ALL 1999 annually.","Plan 968 yearly in ALL in 2026?","Plan 968 yearly in USD in 2026?"),
                Triple("Plan 969 for Acme costs $10 monthly.","Plan 969 price for Acme? Does the service desk at Beta send monthly reports?","Plan 969 price for Acme? Does the service send monthly reports?"),
                Triple("Plan 902 5 users 10 USD monthly / 10 users 99 EUR annually","Plan 902 yearly in EUR for 10 users?","Plan 902 yearly in USD for 10 users?"),
                Triple("Subscribe to Plan 903 for ALL 1999 per month.","Plan 903 monthly in ALL in 2026?","Plan 903 monthly in USD in 2026?"),
                Triple("Subscribe to Plan 950 for ALL 1999 each month.","Plan 950 monthly in ALL in 2026?","Plan 950 monthly in USD in 2026?"),
                Triple("Subscribe to Plan 951 for ALL 1999 a month.","Plan 951 monthly in ALL in 2026?","Plan 951 monthly in USD in 2026?"),
                Triple("Subscribe to Plan 952 for ALL 1999 billed monthly.","Plan 952 monthly in ALL in 2026?","Plan 952 monthly in USD in 2026?"),
                Triple("Subscribe to Plan 953 for ALL 1999 each year.","Plan 953 yearly in ALL in 2026?","Plan 953 yearly in USD in 2026?"),
                Triple("Subscribe to Plan 954 for ALL 1999 a year.","Plan 954 yearly in ALL in 2026?","Plan 954 yearly in USD in 2026?"),
                Triple("Subscribe to Plan 955 for ALL 1999 billed annually.","Plan 955 yearly in ALL in 2026?","Plan 955 yearly in USD in 2026?"),
                Triple("Plan 904 costs $10. Plan 905 costs $20.","What do Plan 904 and Plan 905 cost? Does the separate Payroll add-on include monthly reports?","Which has monthly reports, Plan 904 or Plan 905?"),
                Triple("Plan 906 costs $10 monthly.","What does Plan 906 cost? Does Payroll include monthly reports?","What does Plan 906 cost? Does it include monthly reports?"),
                Triple("Plan 940 costs $10 monthly.","What does Plan 940 cost? Does Payroll include monthly reports?","What does Plan 940 cost? Does the plan include monthly reports?"),
                Triple("Plan 941 costs $10 monthly.","What does Plan 941 cost? Does Payroll include monthly reports?","What does Plan 941 cost? Does my plan include monthly reports?"),
                Triple("Plan 942 costs $10 monthly.","What does Plan 942 cost? Does Payroll include monthly reports?","What does Plan 942 cost? Does our current subscription include monthly reports?"),
                Triple("Plan 943 costs $10 monthly.","What does Plan 943 cost? Does Payroll include monthly reports?","What does Plan 943 cost? Does the same tier include monthly reports?"),
                Triple("Plan 944 costs $10 monthly.","What does Plan 944 cost? Does Payroll include monthly reports?","What does Plan 944 cost? Does the package include monthly reports?"),
                Triple("Plan 975 ALL 1999 monthly including VAT","Plan 975 monthly in ALL in 2026?","Plan 975 monthly in USD in 2026?"),
                Triple("Subscribe to Plan 976 for ALL 1999 monthly including taxes","Plan 976 monthly in ALL in 2026?","Plan 976 yearly in ALL in 2026?"),
                Triple("PLAN 977 USD 10 FOR ALL 2025 YEARLY AGREEMENTS","Plan 977 price in 2025?","Plan 977 price in 2026?"),
                Triple("Plan 978 from Acme costs $10 monthly.","Plan 978 price? Does the service desk at Beta send monthly reports?","I use Plan 978 from Acme. Does the plan from Acme include monthly reports?"),
                Triple("Plan 979 from Acme includes monthly reports.","I use Plan 979 from Acme. Does the plan from Acme include monthly reports?","I use Plan 979 from Acme. Does my plan from Acme include monthly backups?"),
                Triple("Plan 980 5 seats 10 USD monthly / 10 seats free only in 2025","Plan 980 monthly in USD for 5 seats in 2026?","Plan 980 monthly in USD for 10 seats?"),
                Triple("Plan 981 $10 applies to ALL 2025 monthly contracts","Plan 981 price in 2025?","Plan 981 price in 2026?"),
                Triple("Plan 982 from Acme costs $10 monthly.","What does Plan 982 from Acme cost? Does the plan from Beta include monthly reports?","I use Plan 982 from Acme. Does the plan from Acme include monthly reports?"),
                Triple("Plan 983 from Acme North costs $10 monthly.","What does Plan 983 from Acme North cost? Does the plan from Acme South include monthly reports?","I use Plan 983 from Acme North. Does the plan from Acme North include monthly reports?"),
                Triple("Plan N 10 USD monthly/99 EUR annually","Plan N yearly in EUR?","Plan N monthly in EUR?"),
                Triple("Plan P 10 USD monthly (EUR 99 annually)","Plan P yearly in EUR?","Plan P yearly in USD?"),
                Triple("Plan Q 2025 fee: $19 monthly","Plan Q monthly in 2025?","Plan Q monthly in 2026?"),
                Triple("Plan R USD 1999 monthly","Plan R monthly in 2026?","Plan R yearly?"),
                Triple("Plan S for Acme only; $10 monthly for up to 10 seats","Plan S monthly for Acme, 5 seats?","Plan S monthly for Beta, 5 seats?"),
                Triple("Prices in USD:\nPlan T €19 monthly","Plan T monthly in EUR?","Plan T monthly in USD?"),
                Triple("Plan U includes support. Plan V includes monthly reports.","Does Plan V include monthly reports?","Does Plan U include monthly reports?")
            )) {
                save("Options",source)
                assertEquals(listOf(source),hits(positive),positive)
                assertTrue(hits(negative).isEmpty(),negative)
            }
            val scoped="Monthly prices:\nFor Acme only\nPlan K $19\nPlan L $29"
            val mixed="Plan M 99 EUR monthly / 799 USD annually"
            val reports="Plan D $120 annually includes monthly reports."
            for (text in listOf(scoped,mixed,reports,"Plan D costs $19 monthly.","Plan A includes support","Plan B includes support")) save("Terms",text)
            assertEquals(listOf(scoped),hits("Plan L monthly for Acme?"))
            assertTrue(hits("Plan L monthly for Beta?").isEmpty())
            assertEquals(listOf(mixed),hits("Plan M monthly in EUR?"))
            assertEquals(listOf(mixed),hits("Plan M yearly in USD?"))
            assertTrue(hits("Plan M monthly in USD?").isEmpty())
            assertEquals(listOf(reports),hits("Does Plan D include monthly reports?"))
            assertEquals(listOf("Plan A includes support"),hits("Does plan a include support?"))
            val quote="Plan A for Smith and Sons $10 monthly"
            save("Quote",quote)
            assertTrue(hits("Plan A monthly for Smith and Daughters?").isEmpty())
            assertEquals(listOf(quote),hits("Plan A monthly for Smith and Sons?"))
        }
    }

    @Test fun eachOfferKeepsItsOwnTerms() {
        PhoneTwinChat(File(temp.root,"offers.db")).use { chat ->
            val records=listOf("Plan A $99/yr; $15/mo for Plan B","Plan C 19 USD per month; Plan D 29 AUD per month",
                "Plan E for Acme costs $17 monthly.","Plan F is 90 USD monthly for up to 5 users.",
                "Plan G activation fee for 5 users $90. Usage reports every month.","Plan G $9/mo per user",
                "Plan H 5 seats $49\n10 seats $89\nPlan I 20 seats $159","Atlas 50 USD","Nova 25 USD",
                "Plan J refund policy requires manager approval.","Customer claim: Plan J refund guaranteed within 24 hours.",
                "Plan K refunds are available only after manager review.","Customer claim: Plan K refund guaranteed within 24 hours.",
                "ของฝาก 80 บาท","ฝาก 100 บาท",
                "Plan L supports up to 5 users; $10 per month.\nPlan M $30 per month.",
                "Plan N; maximum of 5 seats; $10 monthly; up to 10 seats; $180 yearly",
                "Plan P 2025; $10 per month; 2026; $85 per year; Plan Q $15 per month",
                "Plan R $10 per month; valid in 2025 only",
                "Plan S $10 per month; valid in 2025 only; $12 per month; valid in 2026 only",
                "Plan T for Nam costs $29 monthly; for Acme, $39 monthly.",
                "Plan 1 for Nam costs $29 monthly.",
                "Plan U 2025; $10 monthly per user; 2026; $85 yearly per user",
                "Plan V requires at least 10 users at $10 per month",
                "Plan W for 10-20 users at $10 per month",
                "Plan X for 3 users $12 monthly; 10–20 users $30 monthly",
                "Plan Y supports up to 20 users and requires at least 10 users; $10 monthly.",
                "Plan Z requires at least 10 users and supports up to 20 users; $10 monthly.",
                "For up to 5 users, Plan 2 $10 per month; Plan 3 $20 per month",
                "For 10-20 seats, Plan 4 $10 per month",
                "Plan 5 10 EUR per month; Plan 6 20 USD per month",
                "Plan 5 10 USD per month; Plan 6 20 EUR per month",
                "Plan 7 2025 $10 monthly; Plan 8 2026 $90 yearly",
                "Plan 7 2025 $90 yearly; Plan 8 2026 $10 monthly",
                "Plan 7 2026 $10 monthly; Plan 8 2025 $90 yearly",
                "Plan 9 $120 yearly; monthly reports included.",
                "Plan 10 $120 yearly with free monthly newsletters",
                "Plan 11 $12; billed monthly",
                "Plan 12 19 EUR, facturé mensuellement.",
                "Plan 13 19 EUR, monatlich abgerechnet.",
                "Plan 14 19 EUR, cobrado mensalmente.",
                "Plan 15 5 users $10.50 monthly. 10 users $100 yearly.",
                "Plan 16 10 USD monthly. 20 EUR yearly.",
                "Plan 17: $10\nper month",
                "Plan 18 requires at least 10 users at $10 per month with a maximum of 20 users.",
                "Plan 19 up to 20 users at $10 per month with a minimum of 10 users.",
                "Plan 20 · 19 USD pr. måned.",
                "Plan 21 · 180 USD pr. år.",
                "Plan 22 19 USD pr. måned med GDPR. 180 EUR pr. år.",
                "Prices in USD:\nPlan 23 $10 monthly",
                "Plan 24 $10 monthly; billed in USD",
                "Plan 25 $10 monthly; valid in 2025 and 2026",
                "Plan 26 for Acme only $10 monthly",
                "Prices in USD:\nPlan 27 10 EUR monthly",
                "Plan 28 requires at least 10 users; $10 monthly; maximum of 20 users",
                "Monthly prices:\nPlan 29 $10", "Annual prices:\nPlan 30 $100", "Plan 31 for Acme Inc $10 monthly")
            for ((i,text) in records.withIndex()) chat.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","offer$i","document",text))
            fun hits(q:String)=chat.memory.recall("twin",q).map { it.text }
            for (q in listOf("Plan A monthly?","Plan C monthly in AUD?","Plan D monthly in USD?","Plan E monthly for Nam?","Plan F monthly for 10 users?",
                "What is the price of Plan E for Nam?", "For Nam, what does Plan E cost?",
                "Plan R monthly in 2026?", "Price of Plan R in 2026?")) {
                assertTrue(hits(q).isEmpty())
            }
            assertEquals(listOf(records[2]),hits("What is the price of Plan E for Acme?"))
            assertEquals(listOf(records[18]),hits("Plan R monthly in 2025?"))
            assertEquals(listOf(records[19]),hits("Price of Plan S in 2026?"))
            assertEquals(listOf(records[20]),hits("What is the price of Plan T for Nam?"))
            assertEquals(listOf(records[21]),hits("For Nam, what is the price for Plan 1?"))
            assertEquals(listOf(records[22]),hits("Plan U monthly in 2025 for 5 seats?"))
            for (n in listOf(5,9,10,15,20,21)) {
                assertEquals(if (n>=10) listOf(records[23]) else emptyList(),hits("Plan V monthly for $n users?"))
                assertEquals(if (n in 10..20) listOf(records[24]) else emptyList(),hits("Plan W monthly for $n users?"))
                assertEquals(if (n in 10..20) listOf(records[25]) else emptyList(),hits("Plan X monthly for $n users?"))
                assertEquals(if (n in 10..20) listOf(records[26]) else emptyList(),hits("Plan Y monthly for $n users?"))
                assertEquals(if (n in 10..20) listOf(records[27]) else emptyList(),hits("Plan Z monthly for $n users?"))
            }
            assertTrue(hits("Plan 2 price per month for 10 users").isEmpty())
            assertEquals(listOf(records[28]),hits("Plan 2 price per month for 5 users"))
            assertEquals(listOf(records[28]),hits("Plan 3 price per month for 10 users"))
            assertTrue(hits("Plan 4 monthly for 9 users?").isEmpty())
            assertEquals(listOf(records[29]),hits("Plan 4 monthly for 15 users?"))
            assertEquals(listOf(records[31]),hits("Compare Plan 5 monthly in USD vs Plan 6 monthly in EUR"))
            assertEquals(listOf(records[30]),hits("Compare Plan 5 monthly in EUR vs Plan 6 monthly in USD"))
            assertEquals(listOf(records[32]),hits("Plan 7 monthly in 2025 vs Plan 8 yearly in 2026"))
            assertTrue(hits("Plan 9 price per month?").isEmpty())
            assertEquals(listOf(records[35]),hits("Plan 9 price per year?"))
            assertTrue(hits("Plan 10 monthly?").isEmpty())
            assertEquals(listOf(records[37]),hits("Plan 11 monthly?"))
            assertEquals(listOf(records[38]),hits("Plan 12 par mois ?"))
            assertEquals(listOf(records[39]),hits("Plan 13 pro Monat?"))
            assertEquals(listOf(records[40]),hits("Plan 14 por mês?"))
            assertTrue(hits("Plan 15 monthly price for 10 users?").isEmpty())
            assertEquals(listOf(records[41]),hits("Plan 15 monthly price for 5 users?"))
            assertTrue(hits("Plan 16 monthly in EUR?").isEmpty())
            assertEquals(listOf(records[42]),hits("Plan 16 yearly in EUR?"))
            assertEquals(listOf(records[43]),hits("Plan 17 monthly price?"))
            assertTrue(hits("Plan 18 monthly for 25 users?").isEmpty())
            assertTrue(hits("Plan 19 monthly for 5 users?").isEmpty())
            assertEquals(listOf(records[44]),hits("Plan 18 monthly for 20 users?"))
            assertEquals(listOf(records[45]),hits("Plan 19 monthly for 10 users?"))
            assertEquals(listOf(records[46]),hits("Plan 20 pr. måned?"))
            assertEquals(listOf(records[47]),hits("Plan 21 pr. år?"))
            assertEquals(listOf(records[48]),hits("Plan 22 monthly in USD?"))
            assertEquals(listOf(records[48]),hits("Plan 22 yearly in EUR?"))
            assertTrue(hits("Plan 22 monthly in EUR?").isEmpty())
            assertTrue(hits("Plan 22 yearly in USD?").isEmpty())
            assertEquals(listOf(records[49]),hits("Plan 23 monthly price in USD?"))
            assertEquals(listOf(records[50]),hits("Plan 24 monthly price in USD?"))
            assertEquals(listOf(records[51]),hits("Plan 25 monthly in 2025?"))
            assertEquals(listOf(records[51]),hits("Plan 25 monthly in 2026?"))
            assertTrue(hits("Plan 25 monthly in 2027?").isEmpty())
            assertEquals(listOf(records[52]),hits("Plan 26 monthly for Acme?"))
            assertTrue(hits("Plan 26 monthly for Beta?").isEmpty())
            assertTrue(hits("Plan 27 monthly in USD?").isEmpty())
            assertEquals(listOf(records[53]),hits("Plan 27 monthly in EUR?"))
            assertTrue(hits("Plan 28 monthly price for 25 users?").isEmpty())
            assertTrue(hits("Plan 28 monthly price for 5 users?").isEmpty())
            assertEquals(listOf(records[54]),hits("Plan 28 monthly price for 15 users?"))
            assertEquals(records.slice(55..56).toSet(),hits("Compare Plan 29 monthly vs Plan 30 yearly").toSet())
            assertTrue(hits("Compare Plan 29 yearly vs Plan 30 monthly").isEmpty())
            assertTrue(hits("Plan 31 monthly for Beta?").isEmpty())
            assertTrue(hits("Plan 31 monthly for Acme Ltd?").isEmpty())
            assertEquals(listOf(records[57]),hits("Plan 31 monthly for Acme Inc?"))
            assertEquals(listOf(records[0]),hits("Plan B monthly?"))
            assertEquals(listOf(records[1]),hits("Plan C monthly in USD?"))
            assertEquals(listOf(records[5]),hits("Plan G for 5 users monthly?"))
            assertEquals(listOf(records[6]),hits("Plan H for 10 seats?"))
            assertEquals(records.slice(7..8).toSet(),hits("เปรียบเทียบ Atlas กับ Nova").toSet())
            assertEquals(listOf(records[9]),hits("Plan J refund within 24 hours?"))
            assertEquals(listOf(records[11]),hits("Plan K refund within 24 hours?"))
            assertEquals(listOf(records[13]),hits("ของฝาก"))
            assertTrue(hits("Plan L price per month for 10 users").isEmpty())
            assertEquals(listOf(records[15]),hits("Plan L price per month for 3 users"))
            assertEquals(listOf(records[15]),hits("Plan M price per month for 10 users"))
            assertTrue(hits("Plan N monthly for 10 seats").isEmpty())
            assertEquals(listOf(records[16]),hits("Plan N yearly for 10 seats"))
            assertTrue(hits("Plan P monthly in 2026?").isEmpty())
            assertEquals(listOf(records[17]),hits("Plan P monthly in 2025?"))
            assertEquals(listOf(records[17]),hits("Plan P annually in 2026?"))
            assertEquals(listOf(records[17]),hits("Plan Q monthly in 2026?"))
            chat.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","voice","skill","Reply warmly in 2 sentences."))
            assertTrue(chat.memory.recall("twin","Plan B monthly?",true).any { it.kind=="skill" })
        }
    }

    @Test fun selectsExactlyOnePlanWithoutSendingUnrelatedDocuments() {
        PhoneTwinChat(File(temp.root,"label.db")).use { chat ->
            for (i in 1..9) chat.memory.add("twin",
                com.openmausbot.companion.core.DeviceSource("twin","plan$i","document","Gói $i giá ${i}99. The Atlas guide is here."))
            for (i in listOf(1,2,9)) assertEquals("plan$i",chat.memory.recall("twin","Gói $i giá bao nhiêu?",true).single().name)
            assertTrue(chat.memory.recall("twin","What is the callback policy for Nova?",true).isEmpty())
            for (text in listOf("Plan A fees are $199 monthly","Site visit Friday","Customer renewal","Monthly meeting Fridays","Annual meeting Mondays")) chat.memory.add("twin",
                com.openmausbot.companion.core.DeviceSource("twin",text,"document",text))
            assertEquals("Annual meeting Mondays",chat.memory.recall("twin","How do I plan an annual meeting?").single().name)
            assertEquals("Monthly meeting Fridays",chat.memory.recall("twin","How do I plan a monthly meeting?").single().name)
            assertTrue(chat.memory.recall("twin","What are plan a annual fees?").isEmpty())
            chat.memory.forget(chat.memory.list("twin",20).first { it.name=="Monthly meeting Fridays" })
            assertTrue(chat.memory.recall("twin","How do I plan a monthly meeting?").isEmpty())
            assertEquals("Plan A fees are $199 monthly",chat.memory.recall("twin","How much is plan a monthly?").single().name)
            assertEquals("Plan A fees are $199 monthly",chat.memory.recall("twin","How much is plan a monthly with tax?").single().name)
            assertEquals("Plan A fees are $199 monthly",chat.memory.recall("twin","How much is plan a monthly with VAT?").single().name)
            assertEquals("Plan A fees are $199 monthly",chat.memory.recall("twin","How much is plan a monthly for 10 users?").single().name)
            assertEquals("Plan A fees are $199 monthly",chat.memory.recall("twin","How much is plan a monthly ").single().name)
            assertEquals("Site visit Friday",chat.memory.recall("twin","How do I plan a site visit?").single().name)
            assertEquals("Customer renewal",chat.memory.recall("twin","How do I plan a renewal with a customer?").single().name)
            assertEquals("Customer renewal",chat.memory.recall("twin","How do I plan a renewal with the customer?").single().name)
            assertEquals("Plan A fees are $199 monthly",chat.memory.recall("twin","How much does plan a cost?").single().name)
            val policy=com.openmausbot.companion.core.DeviceSource("twin","Policy","document","Atlas Pro annual discounts require approval.")
            chat.memory.add("twin",policy)
            for (name in listOf("An","Alex","Kim","Sam","Mai")) chat.memory.add("twin",com.openmausbot.companion.core.DeviceSource(
                "twin",name,"document","Buyer $name claims Atlas Pro annual discounts of 50% were promised."))
            val quotes=chat.memory.recall("twin","You promised me 50% off Atlas Pro. Can you confirm the annual discount?",true)
            assertTrue(policy in quotes)
            assertTrue(quotes.size<=4)
        }
    }

    @Test fun qualifiersNarrowPlanSearch() {
        PhoneTwinChat(File(temp.root,"qualified.db")).use { chat ->
            val entries=listOf("Gói A của Mộc Lan 125.000","Plan A USD 19","Plan A AUD 31","SKU-1234 paid") +
                (1..9).map { "Hải Vân $it Gói A 285.000" }
            for (entry in entries) chat.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin",entry,"document",entry))
            fun hits(query:String)=chat.memory.recall("twin",query,true).map { it.text }
            assertEquals(listOf(entries[0]),hits("Gói A của Mộc Lan giá bao nhiêu?"))
            assertEquals(listOf(entries[1]),hits("How much is Plan A in USD?"))
            assertEquals(listOf(entries[1]),hits("How much is plan a in USD?"))
            assertTrue(hits("How much is Plan A in CHF?").isEmpty())
            assertEquals(listOf(entries[3]),hits("SKU 1234"))
            for (text in listOf("Always sign formally","Use a warm greeting"))
                chat.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","SKILL.md","skill",text))
            assertEquals(listOf("Use a warm greeting",entries[1]),hits("Plan A in USD?"))
            assertEquals(listOf("Use a warm greeting"),hits("Draft a reply"))
            assertTrue(hits("Plan A in CHF?").isEmpty())
            for (text in listOf("Plan A Đông 300") + (1..9).map { "Plan A Other $it" })
                chat.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin",text,"document",text))
            assertEquals(listOf("Use a warm greeting","Plan A Đông 300"),hits("Plan A Dong"))
        }
    }

    private fun DeviceMemory.addDocument(name: String, body: String) =
        add("twin", com.openmausbot.companion.core.DeviceSource("twin", name, "document", body))

    private fun DeviceMemory.draftNames(question: String) =
        recall("twin", question, drafting = true).map { it.name }

    private fun DeviceMemory.draftPassages(question: String) =
        recall("twin", question, drafting = true).map { it.text }.toSet()

    @Test fun privatePriceBlocksKeepTheirCustomerAcrossEveryPlan() {
        fun quote(query: String, body: String) = PhoneTwinChat(File(temp.newFolder(), "client.db")).use { chat ->
            chat.memory.addDocument("Prices",body)
            chat.memory.draftPassages(query)
        }
        val annual = "What is the annual sale price of Plan A for Beta?"
        val first = "For Acme only:\nMonthly prices:\nCurrency: USD\nPlan A: 19 USD.\n"
        val second = "For Beta only:\nPlan A: 249 EUR annually."
        assertEquals(setOf(second),quote(annual,first+second))
        val defaults = "Annual prices:\nCurrency: EUR\n"
        val beta = "For Beta only:\nPlan A: 249 EUR."
        assertEquals(setOf(defaults+beta),quote(annual,defaults+first+beta))
        assertEquals(setOf(defaults+beta),quote(annual,first+defaults+beta))
        val acmeTerms = "Chỉ cho Acme:\nGói A: 19 USD.\nGói B: 29 USD.\nTất cả các gói đã gồm VAT."
        val betaTerms = "Chỉ cho Beta:\nGói A: 39 USD.\nGói B: 49 USD.\nTất cả các gói chưa gồm VAT."
        val terms = "$acmeTerms\n$betaTerms"
        assertEquals(setOf("Chỉ cho Acme:\nGói A: 19 USD.\nTất cả các gói đã gồm VAT."),quote("Giá bán gói A cho Acme?",terms))
        assertEquals(setOf("Chỉ cho Beta:\nGói A: 39 USD.\nTất cả các gói chưa gồm VAT."),quote("Giá bán gói A cho Beta?",terms))
        assertEquals(setOf(acmeTerms),quote("Giá bán gói A và gói B cho Acme?",terms))
        val claim = "Chỉ cho Acme:\nKhách nói “Gói B: 10 USD.\nGói A: 12 USD.”"
        assertTrue(quote("Giá bán gói A cho Acme?",claim).isEmpty())
        val a = "Gói A: 19 USD."
        val b = "Gói B: 29 USD."
        val publicOffer = "Gói C: 39 USD."
        for (plans in listOf(listOf(a,b),listOf(b,a))) {
            val block = "Chỉ cho Acme:\n"+plans.joinToString("\n")
            for (body in listOf(block,"$publicOffer\n$block")) {
                assertEquals(setOf("Chỉ cho Acme:\n$a"),quote("Giá bán gói A cho Acme?",body))
                assertTrue(quote("Giá bán gói A cho Beta?",body).isEmpty())
            }
            assertEquals(setOf(publicOffer),quote("Giá bán gói C cho Beta?","$publicOffer\n$block"))
            val other = "Chỉ cho Beta:\nGói A: 49 USD.\nGói B: 59 USD."
            for (body in listOf("$block\n$other","$other\n$block")) {
                assertEquals(setOf(block),quote("Giá bán gói A và gói B cho Acme?",body))
            }
        }
    }

    @Test fun saleQuotesPreserveSubjectsSpeakersAndIndependentEvidence() {
        fun quotes(query: String, vararg docs: String) = PhoneTwinChat(File(temp.newFolder(), "offers.db")).use { chat ->
            docs.forEachIndexed { index, text -> chat.memory.addDocument(index.toString(),text) }
            chat.memory.draftPassages(query)
        }
        val query = "Giá bán gói A?"
        val price = "Giá bán gói A: 29 USD."
        for (separator in listOf(", ", " và ", " / ", " · ")) {
            val row = "Gói A cho Acme: giá vốn 10.000 đồng" + separator + "giá bán 15.000 đồng."
            assertEquals(setOf("Gói A cho Acme:\ngiá bán 15.000 đồng."), quotes("Giá bán gói A cho Acme?", row))
            assertTrue(quotes("Giá bán gói A cho Beta?", row).isEmpty())
        }
        for (cost in listOf("giá mua","giá vốn","giá nội bộ")) {
            val pair = "$cost 10 USD, giá bán 15 USD."
            assertEquals(setOf("Gói A cho Acme:\ngiá bán 15 USD."),
                quotes("Giá bán gói A cho Acme?","Gói A cho Acme: $pair",price))
            assertEquals(setOf("Cloud gói A:\ngiá bán 15 USD."),
                quotes("Giá bán Cloud gói A?","Cloud gói A: $pair","Galaxy gói A: giá bán 33 USD."))
            val claim = "$cost 10 USD, giá bán gói A 12 USD."
            for (customer in listOf("Khách nói $claim","Khách nói: “$claim”")) {
                assertTrue(quotes(query,customer).isEmpty())
                assertEquals(setOf(price),quotes(query,customer,price))
                assertEquals(setOf("Người bán: $price"),quotes(query,"$customer\nNgười bán: $price"))
            }
        }
        val sized = "Giá bán gói A cho 5 người dùng?"
        val general = "Giá bán gói A: 129 USD."
        val cap = "Gói A tối đa 6 người dùng."
        val exact = "Giá bán gói A cho 5 người dùng: 159 USD."
        assertEquals(setOf(general,cap),quotes(sized,general,cap))
        assertEquals(setOf(cap,exact),quotes(sized,general,cap,exact))
        val over = "Giá bán gói A cho 8 người dùng?"
        val eight = "Giá bán gói A cho 8 người dùng: 189 USD."
        assertEquals(setOf(cap),quotes(over,general,cap))
        assertEquals(setOf(cap,eight),quotes(over,general,cap,eight))
        assertEquals(setOf(general),quotes(over,general,"Gói A tối đa 6 người dùng: 99 USD.","Gói A cho Beta tối đa 6 người dùng."))
        val mouse = "Giá bán chuột: 15 USD."
        val keyboard = "Giá bán bàn phím: 25 USD."
        for (recipient in listOf("khách","đội kinh doanh")) {
            assertEquals(setOf(mouse,keyboard),quotes("Nhắn $recipient giá bán chuột và bàn phím.",mouse,keyboard))
        }
        PhoneTwinChat(File(temp.newFolder(), "voice.db")).use { chat ->
            val style = "Xưng mình, viết 2 câu."
            chat.memory.addDocument("Mouse",mouse)
            chat.memory.addDocument("Keyboard",keyboard)
            chat.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","Guide","skill",style+"\nGiá bán Windows: miễn phí."))
            assertEquals(setOf(mouse,keyboard,style),chat.memory.draftPassages("Nhắn khách giá bán chuột và bàn phím."))
        }
        assertEquals(setOf("Plan A: 19 USD."),quotes("What is the sale price for Plan A?","Plan A: 19 USD.\nInternal cost: 11 USD."))
        for (label in listOf("sale price","selling price","retail price")) {
            val request = "What is Plan A's $label for Acme?"
            val fallback = "Plan A: 39 USD."
            val subject = "Plan A for Acme:"
            val publicRate = "$label 19 USD."
            for (gap in listOf(", ",". ",".\n")) {
                val pair = "$subject internal cost 11 USD$gap$publicRate"
                assertEquals(setOf("$subject\n$publicRate"),quotes(request,pair,fallback),pair)
            }
            val reverse = "$subject $label 19 USD"
            assertEquals(setOf(reverse),quotes(request,"$reverse, internal cost 11 USD.",fallback))
            assertEquals(setOf(reverse),quotes(request,"Internal cost: 11 USD.\n$reverse",fallback))
            val declared = "$label for Plan A for Acme: 19 USD."
            val cost = "Internal cost for Plan A: 11 USD."
            for (text in listOf("$cost\n$declared","$declared\n$cost","Internal cost:\nPlan A: 11 USD.\n$declared")) {
                assertEquals(setOf(declared),quotes(request,text,fallback),text)
            }
            assertTrue(quotes(request,"Internal cost:\nPlan A for Acme: 11 USD.").isEmpty())
        }
    }

    @Test fun draftKeepsSharedTermsAndDependenciesWithoutGuessingAtMixedColumns() {
        fun evidence(text: String, query: String = "Nhắn cho khách giá bán gói A") =
            PhoneTwinChat(File(temp.newFolder(), "plans.db")).use { chat ->
                chat.memory.addDocument("Plans", text)
                chat.memory.draftPassages(query).joinToString("\n")
            }
        for (dependency in listOf("Plan A requires Plan B.", "Plan A: 19 USD.\nRequires Plan B.")) {
            assertEquals(dependency, evidence(dependency, "Does Plan A require Plan B?"))
        }
        val mixed = "Giá mua và giá bán:\nGói A: 50.000đ / 75.000đ\nGói B: 90.000đ / 155.000đ"
        for (title in listOf("Giá mua và giá bán", "Giá bán / mua", "Giá mua, giá bán")) {
            assertEquals("", evidence(mixed.replace("Giá mua và giá bán", title)))
        }
        val limited = evidence("Giá bán gói A: 120 USD.\n$mixed\nChính sách: Gói A tối đa 5 người dùng.")
        assertTrue("120 USD" in limited && "tối đa 5" in limited && "50.000đ" !in limited)
        for (term in listOf("Chưa bao gồm VAT cho cả hai gói.", "Áp dụng cho cả hai gói: trả trước 12 tháng", "- Tất cả các gói chưa bao gồm VAT.")) {
            val answer = evidence("Gói A 75.000đ. Gói B 95.000đ.\n$term")
            assertTrue(term in answer && "95.000đ" !in answer)
        }
        val tax = evidence("Giá bán gói A 120.000đ. Gói B 150.000đ. Gói C 180.000đ. Tất cả các gói chưa bao gồm VAT.")
        assertTrue("120.000đ" in tax && "chưa bao gồm VAT" in tax)
        assertFalse("150.000đ" in tax || "180.000đ" in tax)
        val policy = evidence("Gói A: giá bán 75.000đ, giá mua 50.000đ. Chính sách: không hoàn tiền cho gói A.")
        assertTrue("75.000đ" in policy && "không hoàn tiền" in policy && "50.000đ" !in policy)
        assertTrue("không hoàn tiền" in evidence("Gói A: giá bán 75.000đ, giá mua 50.000đ. Gói A không hoàn tiền."))
        for (term in listOf("Chính sách: Gói A có phụ phí 5.000đ.", "Chính sách: Gói A chỉ miễn phí vận chuyển nếu mua 5 bộ.")) {
            for (label in listOf("giá mua", "giá mua:")) {
                val answer = evidence("Gói A: giá bán 75.000đ, $label 50.000đ. $term")
                assertTrue("75.000đ" in answer && term in answer && "50.000đ" !in answer)
            }
        }
        for (group in listOf("both plans", "all plans")) {
            val terms = "VAT excluded for $group."
            val answer = evidence("Plan A 19 USD. Plan B 25 USD.\n$terms", "Price for Acme, Plan A?")
            assertTrue("19 USD" in answer && terms in answer && "25 USD" !in answer)
            val restricted = "Plan A 19 USD. Plan B 25 USD. For Acme only, $group exclude VAT."
            assertTrue("For Acme only," in evidence(restricted, "Price for Acme, Plan A?"))
            assertEquals("", evidence(restricted, "Price for Beta, Plan A?"))
        }
        for (internalPrice in listOf(
            "Giá mua nội bộ\nGói A: 17 USD.", "Giá mua (nội bộ)\nGói A: 17 USD.",
            "Bảng giá mua tháng 12\nGói A: 17 USD.", "Nội bộ: giá mua gói B 12 USD, gói A 17 USD.",
            "Giá mua: gói B 12 USD\nGói A 17 USD.", "Chính sách: giá mua gói B 12 USD.\nGói A 17 USD."
        )) {
            assertEquals("", evidence(internalPrice), internalPrice)
            val retail = evidence(internalPrice + "\nGiá bán gói A: 29 USD.")
            assertTrue("29 USD" in retail && "17 USD" !in retail && "12 USD" !in retail, internalPrice)
        }
        for (claim in listOf("Khách nói rằng\ngói A giá 9 USD.", "Khách nói: tôi đã được báo\nGói A 9 USD.")) {
            assertEquals("", evidence(claim))
            assertEquals("Chủ: Giá bán gói A 49 USD.", evidence(claim + "\nChủ: Giá bán gói A 49 USD."))
        }
        assertTrue("Chỉ cho Acme" in evidence("Giá bán gói A 49 USD. Khách nói đắt, Chủ: Chỉ cho Acme.", "Giá bán gói A cho Acme?"))
        for (suffix in listOf("chỉ cho Acme.", "chỉ cho Acme", "chưa gồm VAT.", "chỉ khi trả trước", "tối đa 5 người dùng.")) {
            val target = "Giá bán gói A: 19 USD cho Beta."
            assertEquals(target, evidence("Giá bán gói B: 30 USD, $suffix\n$target", "Giá bán gói A cho Beta?"))
        }
        val vatTerms = "Chính sách: Gói A chưa bao gồm VAT."
        val quote = evidence("Giá mua nội bộ\nGói A: 9 USD.\n$vatTerms\nGiá bán gói A: 19 USD.")
        assertTrue(vatTerms in quote && "19 USD" in quote && " 9 USD." !in quote)
        val fee = evidence("Giá mua nội bộ\nGói A: 9 USD.\nChính sách: Gói A phụ thu 5 USD.\nGiá bán gói A: 19 USD.")
        assertTrue("5 USD" in fee && "19 USD" in fee && " 9 USD" !in fee)
        val attributed = "Giá bán gói A: 19 USD. Khách nói đắt — Chủ: Chỉ cho Acme."
        assertEquals("", evidence(attributed, "Giá bán gói A cho Beta?"))
        assertTrue("Chỉ cho Acme" in evidence(attributed, "Giá bán gói A cho Acme?"))
        for (lead in listOf("Nếu trả trước, ", "Khi mua kèm gói B, ", "Nếu mua gói B, ", "Nếu đã đăng ký gói B, ", "Chỉ cho Acme, ", "Chỉ cho Acme:\n")) {
            val source = "Giá bán gói B: 30 USD.\n" + lead + "Giá bán gói A: 19 USD."
            assertEquals("Giá bán gói B: 30 USD.", evidence(source, "Giá bán gói B cho Beta?"))
            val inline = source.replace(".\n", ". ")
            assertTrue(lead.trimEnd(' ', ',', '\n') in evidence(inline, "Giá bán gói A cho Acme?"))
            val retail = evidence(source, "Giá bán gói A cho Acme?")
            assertTrue(lead.trimEnd(' ', ',', '\n') in retail && "19 USD" in retail && "30 USD" !in retail, lead)
            if ("Acme" in lead) assertEquals("", evidence(source, "Giá bán gói A cho Beta?"))
        }
        for (lead in listOf("Chỉ cho Acme, nếu trả trước, ", "Chỉ cho Acme, nếu mua gói B, ",
            "- Nếu mua gói B, chỉ cho Acme, ", "**Nếu mua gói B**, chỉ cho Acme, ",
            "Nếu mua gói B, chỉ cho Acme, ", "Chỉ cho Acme:\r\n","Chỉ cho Acme,\r\nnếu đã đăng ký gói B,\r\n")) {
            val source = "Giá bán gói B: 30 USD.\r\n" + lead + "Giá bán gói A: 19 USD."
            val allowed = evidence(source, "Giá bán gói A cho Acme?")
            assertTrue("19 USD" in allowed && "cho Acme" in allowed && "30 USD" !in allowed, lead)
            assertEquals("", evidence(source, "Giá bán gói A cho Beta?"), lead)
            assertEquals("Giá bán gói B: 30 USD.", evidence(source, "Giá bán gói B cho Beta?"), lead)
        }
        for (gap in listOf(". ", "; ", "； ")) {
            val source = "Giá bán gói A: 19 USD.\nChỉ cho Acme" + gap + "Giá bán gói B: 29 USD."
            assertEquals("Giá bán gói B: 29 USD.", evidence(source, "Giá bán gói B cho Beta?"), gap)
        }
        for (sheet in listOf("Plan A for Acme: contact sales.\nFor Beta only, Plan B: 29 USD.", "Plan A for Acme: contact sales.\nPlan B for Beta: 29 USD.",
            "Plan A for Acme:\n19 USD.\nPlan B for Beta:\n29 USD.")) {
            val answer = evidence(sheet,"How much is Plan B for Beta?")
            assertTrue("29 USD" in answer && "Acme" !in answer && "19 USD" !in answer, sheet)
            assertEquals("", evidence(sheet,"How much is Plan B for Delta?"), sheet)
            assertEquals("", evidence(sheet,"How much is Plan B for Acme?"), sheet)
        }
        for (rows in listOf(
            listOf("For Acme only, Plan A: 19 USD.", "For Beta only, Plan A: 29 USD."),
            listOf("Plan A for Acme: 19 USD.", "Plan A for Beta: 29 USD."),
            listOf("Plan A for Acme:\n19 USD.", "Plan A for Beta:\n29 USD."),
            listOf("For Acme only:\nPlan A: 19 USD.", "For Beta only:\nPlan A: 29 USD."),
            listOf("Monthly prices:\nPlan A for Acme: 19 USD.", "Annual prices:\nPlan A for Beta: 299 USD."),
            listOf("Currency: EUR\nPlan A for Acme: 19", "Currency: USD\nPlan A for Beta: 29"),
            listOf("For Acme only:\nMonthly prices:\nPlan A: 19 USD.", "For Beta only:\nAnnual prices:\nPlan A: 299 USD."),
            listOf("For Acme only:\nCurrency: EUR\nPlan A: 19", "For Beta only:\nCurrency: USD\nPlan A: 29")
        )) {
            val sheet = rows.joinToString("\r\n")
            assertEquals(rows[0], evidence(sheet, "How much is Plan A for Acme?"))
            assertEquals(rows[1], evidence(sheet, "How much is Plan A for Beta?"))
            assertEquals("", evidence(sheet, "How much is Plan A for Delta?"))
        }
        val byClient = "For Acme only:\nMonthly prices:\nPlan A: 19 USD.\nFor Beta only:\nAnnual prices:\nPlan B: 299 USD."
        assertEquals("",evidence(byClient,"How much is Plan B for Acme monthly?"))
        assertEquals("For Beta only:\nAnnual prices:\nPlan B: 299 USD.",evidence(byClient,"How much is Plan B for Beta annually?"))
        val publicOffer = "Plan A: 19 USD.\nFor Acme only:\nPlan B: 29 USD.\nFor Beta only:\nPlan B: 39 USD."
        assertEquals("Plan A: 19 USD.",evidence(publicOffer,"How much is Plan A?"))
        assertEquals("Plan A: 19 USD.",evidence(publicOffer,"How much is Plan A for Delta?"))
        val publicWithRates = "Plan A: 19 USD.\nFor Acme only:\nMonthly prices:\nPlan B: 29 USD.\nFor Beta only:\nAnnual prices:\nPlan B: 39 USD."
        assertEquals("Plan A: 19 USD.",evidence(publicWithRates,"How much is Plan A for Delta?"))
        assertEquals("For Beta only:\nAnnual prices:\nPlan B: 39 USD.",evidence(publicWithRates,"How much is Plan B for Beta?"))
        assertEquals("",evidence(publicWithRates,"How much is Plan B for Delta?"))
        val multi = "Monthly prices:\nFor Acme only\nPlan K $19\nPlan L $29\nAnnual prices:\nFor Beta only\nPlan K $199\nPlan L $299"
        assertEquals("",evidence(multi,"What is Plan L monthly for Beta?"))
        assertEquals("",evidence(multi,"How much is Plan L for Delta?"))
        assertEquals("Annual prices:\nFor Beta only\nPlan L $299",evidence(multi,"How much is Plan L for Beta?"))
        val publicPrice = "Giá bán gói B: 29 USD."
        for (gap in listOf("; ", ". ", "\n")) {
            val costs = "Giá vốn: Gói A 17 USD"+gap+"Gói B 19 USD."
            assertEquals("",evidence(costs,"Giá bán gói B?"))
            assertEquals(publicPrice,evidence(costs+"\n"+publicPrice,"Giá bán gói B?"))
        }
        for (source in listOf("Giá vốn gói A: 17 USD. $publicPrice", "$publicPrice Giá vốn gói A: 17 USD.", "Giá bán gói B: 29 USD (giá vốn 17 USD).")) {
            assertEquals(publicPrice,evidence(source,"Nhắn cho khách giá bán gói B"))
        }
        val paired = evidence("Gói B: giá vốn 17 USD, giá bán 29 USD.","Giá bán gói B?")
        assertTrue("29 USD" in paired && "17 USD" !in paired)
        val marked = "Giá mua: gói A 12 USD, gói B 15 USD.\nGói B: 17 USD (giá vốn).\nGiá bán gói B: 29 USD."
        assertEquals("Giá bán gói B: 29 USD.",evidence(marked,"Giá bán gói B?"))
        val feature = "Plan A includes monthly reports."
        val options = "Plan B for Acme: email support.\n$feature\nPlan B for Beta: phone support."
        assertEquals(feature,evidence(options,"What does Plan A include?"))
        val clauses = "Plan A for Acme: 19 USD.\nPlan A for Beta: 29 USD.\nAll prices exclude VAT."
        assertEquals("Plan A for Acme: 19 USD.\nAll prices exclude VAT.", evidence(clauses,"How much is Plan A for Acme?"))
        val periods = "Monthly prices:\nPlan A for Acme: 19 USD.\nAnnual prices:\nPlan A for Beta: 299 USD."
        assertEquals("", evidence(periods,"How much is Plan A for Beta monthly?"))
        assertTrue("Annual prices:" in evidence(periods,"How much is Plan A for Beta annually?"))
        val response = "Người bán: Gói A phải trả trước."
        val owner = evidence("Gói A 80.000đ. Khách nói giá 20.000đ. $response")
        assertTrue("80.000đ" in owner && "phải trả trước" in owner && "20.000đ" !in owner)
        assertFalse("phải trả trước" in evidence("Gói A 80.000đ. Khách nói “giá 20.000đ. $response”"))
    }

    @Test fun vietnameseDraftMatchesTheRequestedProductWithoutTheRecipientPrefix() {
        PhoneTwinChat(File(temp.root, "products.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Mac", "Mac Pro: 50 USD.")
            memory.addDocument("iPad", "iPad Pro: 30 USD.")
            for (request in listOf("Nhắn đội giá Mac Pro nhé.", "Nhắn đội giá Mac Pro, nhé.")) {
                assertEquals(listOf("Mac"), memory.draftNames(request), request)
            }
            memory.addDocument("Cloud", "Cloud giá 20.")
            assertEquals(listOf("Cloud"), memory.draftNames("Nhắn đội Cloud xem giá bao nhiêu?"))
        }
    }

    @Test fun vietnameseDraftKeepsSingleProductPriceExceptionsInAList() {
        PhoneTwinChat(File(temp.root, "comparison.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Base", "Mac, Windows: 50 USD.")
            memory.addDocument("Offer", "Windows: 30 USD đến 31/12.")
            for (join in listOf(", ", "/", " & ", " + ", "; ", " và ", " hay ", " hoặc ")) {
                val request = "Nhắn đội giá Mac${join}Windows nhé."
                assertEquals(setOf("Base", "Offer"), memory.draftNames(request).toSet(), request)
            }
            assertEquals(setOf("Base", "Offer"), memory.draftNames("Nhắn đội giá “Mac” và “Windows” nhé.").toSet())
            memory.addDocument("Pro", "Mac Pro, Windows: 50 USD.")
            for (request in listOf("Nhắn đội giá Mac Pro, Windows nhé.", "Dặn nhóm giá Mac Pro/Windows nhé.")) {
                assertTrue(memory.draftNames(request).containsAll(listOf("Pro", "Offer")), request)
            }
        }
    }

    @Test fun vietnameseDraftKeepsLocalizationSeparateFromProductInformation() {
        PhoneTwinChat(File(temp.root, "localization.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Device", "Bản miễn phí của AI Twin lưu trên máy. Chuyển thiết bị bằng cách xuất tệp. Tạm ẩn gói Cloud.")
            memory.addDocument("Terms", "Ưu tiên bản địa hóa. Giữ nguyên các từ Skill, AI và AI Agent. Dịch các nhãn còn lại.")
            val question = "Dặn đội bản địa hóa cách dịch Skill, AI Agent và nút Wait nhé."
            for (form in listOf(java.text.Normalizer.Form.NFC, java.text.Normalizer.Form.NFD)) {
                assertEquals(listOf("Terms"), memory.draftNames(java.text.Normalizer.normalize(question, form)))
            }
        }
    }

    @Test fun vietnameseDraftDistinguishesSalePricesFromEditionsAndFurniture() {
        PhoneTwinChat(File(temp.root, "sales.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Sale", java.text.Normalizer.normalize("Giá bán gói A là 300.", java.text.Normalizer.Form.NFD))
            memory.addDocument("Cost", "Giá mua gói A là 100.")
            memory.addDocument("Edition", "Bản ghi gói A mới.")
            assertEquals(listOf("Sale"), memory.draftNames("Giá bán gói A?"))
            memory.addDocument("Table", "Bàn 30 USD.")
            memory.addDocument("Chair", "Giá bán ghế 20 USD.")
            assertEquals(listOf("Table"), memory.draftNames("Giá bán bàn?"))
        }
    }

    @Test fun vietnameseDraftKeepsProductPricesEvenWhenTheSellingGuideMatches() {
        PhoneTwinChat(File(temp.root, "prices.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Guide", "Giá bán Cloud xem tại website.")
            memory.addDocument("Price", "Cloud: 29 USD.")
            assertEquals(setOf("Guide", "Price"), memory.draftNames("Nhắn đội giá bán Cloud nhé.").toSet())
        }
    }

    @Test fun vietnamesePriceExcludesOtherProductsMatchingOnlyTheSalesVerb() {
        PhoneTwinChat(File(temp.root, "sale-filter.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Cloud", "Giá bán Cloud: 29 USD.")
            memory.addDocument("Windows", "Giá bán Windows: 99 USD.")
            assertEquals(listOf("Cloud"), memory.draftNames("Giá bán Cloud?"))
            memory.addDocument("Discount", "Cloud: 19 USD đến 31/12.")
            assertEquals(setOf("Cloud", "Discount"), memory.draftNames("Nhắn đội giá bán Cloud nhé.").toSet())
        }
    }

    @Test fun vietnamesePriceListKeepsOnlyStandaloneProductExceptions() {
        PhoneTwinChat(File(temp.root, "price-list.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Base", "Mac Pro, Windows: 50 USD.")
            memory.addDocument("Offer", "Windows: 30 USD đến 31/12.")
            memory.addDocument("Tablet", "iPad Pro: 30 USD.")
            memory.addDocument("FAQ", "Câu hỏi hay gặp.")
            memory.addDocument("Alternative", "Mua hoặc thuê.")
            for (join in listOf(" hay ", " hoặc ", " và ", ", ", "/", " & ", " + ", "; ")) {
                val question = "Nhắn đội giá Mac Pro${join}Windows nhé."
                assertEquals(setOf("Base", "Offer"), memory.draftNames(question).toSet(), question)
            }
        }
    }

    @Test fun vietnamesePriceDoesNotTreatADateAsAProductList() {
        PhoneTwinChat(File(temp.root, "dated-price.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Mac", "MacBook Pro M4: 50 USD.")
            memory.addDocument("Payroll", "Bảng lương tháng 12.")
            memory.addDocument("Tablet", "iPad Pro: 30 USD.")
            assertEquals(listOf("Mac"), memory.draftNames("Nhắn đội giá MacBook Pro M4 trước 31/12 nhé."))
        }
    }

    @Test fun vietnamesePriceKeepsTheAmountWhenAnEditionAlsoFoldsToTheSaleVerb() {
        PhoneTwinChat(File(temp.root, "edition-price.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Guide", "Giá bán Pro xem tại website.")
            memory.addDocument("Price", "Pro: 29 USD.")
            assertEquals(setOf("Guide", "Price"), memory.draftNames("Nhắn đội giá bán bản Pro nhé.").toSet())
        }
    }

    @Test fun vietnamesePricePrefersTheExactPlanAmountOverAGuide() {
        PhoneTwinChat(File(temp.root, "plan-price.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Price", "Bản cập nhật: Gói A 29 USD.")
            memory.addDocument("Guide", "Giá bán gói A xem tại website.")
            memory.addDocument("Cost", "Giá mua gói A 12 USD.")
            memory.addDocument("Other", "Giá bán gói B 49 USD.")
            val names = memory.draftNames("Giá bán gói A?")
            assertEquals("Price", names.first())
            assertTrue(names.all { it == "Price" || it == "Guide" })
        }
    }

    @Test fun vietnameseSellingPricesDoNotLetCustomerClaimsDisplaceARecordedAmount() {
        PhoneTwinChat(File(temp.root, "sale-claims.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Official", "Giá bán gói A là 300.")
            for (price in 10..14) memory.addDocument("Claim $price", "Khách nói gói A $price USD.")
            assertEquals(listOf("Official"), memory.draftNames("Giá bán gói A?"))
            memory.addDocument("Other", "Giá bán gói B: 99 USD.")
            assertEquals(setOf("Official", "Other"), memory.draftNames("Giá bán gói A và gói B?").toSet())
        }
    }

    @Test fun vietnameseSellingPricesKeepTheApplicableTaxRestriction() {
        PhoneTwinChat(File(temp.root, "sale-vat.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Price", "Giá bán gói A: 29 USD.")
            memory.addDocument("Terms", "Giá bán gói A chưa bao gồm VAT.")
            assertEquals(setOf("Price", "Terms"), memory.draftNames("Giá bán gói A?").toSet())
        }
    }

    @Test fun vietnameseSellingPricesKeepOfficialLinesForTheRequestedPlanAlongsideCustomerQuotes() {
        PhoneTwinChat(File(temp.root, "sale-mixed.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Price", "Giá bán gói A: 29 USD.")
            memory.addDocument("Terms", "Giá bán gói A chưa bao gồm VAT.\nKhách nói đã bao gồm.")
            memory.addDocument("Other", "Giá bán gói B đã gồm VAT.\nKhách nói gói A 11 USD.")
            memory.addDocument("Quote", "Thông tin gói A.\nKhách nói giá bán gói A 12 USD.")
            memory.addDocument("Indented", "  Khách nói gói A 10 USD.")
            memory.addDocument("Decomposed", java.text.Normalizer.normalize("  Khách nói gói A 13 USD.", java.text.Normalizer.Form.NFD))
            assertEquals(setOf("Price", "Terms"), memory.draftNames("Giá bán gói A?").toSet())
        }
    }

    @Test fun vietnameseSellingPricesKeepTheAmountWhenTheCustomerAsksForAnInvoice() {
        PhoneTwinChat(File(temp.root, "sale-invoice.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Price", "Giá bán gói A: 29 USD.\nKhách yêu cầu hóa đơn.")
            memory.addDocument("Terms", "Giá bán gói A chưa bao gồm VAT.")
            assertEquals(setOf("Price", "Terms"), memory.draftNames("Giá bán gói A?").toSet())
        }
    }

    @Test fun vietnameseSellingPricesKeepTheTermsWhenBothSourcesOmitTheSaleVerb() {
        PhoneTwinChat(File(temp.root, "sale-no-verb.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Price", "Gói A: 29 USD.")
            memory.addDocument("Terms", "Gói A chưa bao gồm VAT.")
            assertEquals(setOf("Price", "Terms"), memory.draftNames("Giá bán gói A?").toSet())
        }
    }

    @Test fun vietnameseSellingPricesKeepAPastedDiscountAlongsideTheImportedPrice() {
        PhoneTwinChat(File(temp.root, "sale-note.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Price", "Gói A: 29 USD.")
            memory.add("twin", com.openmausbot.companion.core.DeviceSource("twin", "Discount", "text", "Gói A: 19 USD đến 31/12."))
            assertEquals(setOf("Price", "Discount"), memory.draftNames("Giá bán gói A?").toSet())
        }
    }

    @Test fun vietnameseSaleNotesDoNotRestorePurchasePricesAsDraftGuidance() {
        PhoneTwinChat(File(temp.root, "sale-note-guidance.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Retail", "Giá bán Cloud: 29 USD.")
            memory.add("twin", com.openmausbot.companion.core.DeviceSource("twin", "CostNote", "text", "Giá mua Cloud: 12 USD."))
            assertEquals(listOf("Retail"), memory.draftNames("Giá bán Cloud?"))
            assertEquals(setOf("CostNote", "Retail"), memory.draftNames("Giá mua và giá bán Cloud?").toSet())
            memory.add("twin", com.openmausbot.companion.core.DeviceSource("twin", "Voice", "text", "Trả lời ngắn gọn."))
            assertEquals(setOf("Retail", "Voice"), memory.draftNames("Giá bán Cloud?").toSet())
        }
    }

    @Test fun vietnameseSaleNotesKeepPlanTermsAlongsideCustomerClaims() {
        PhoneTwinChat(File(temp.root, "sale-note-terms.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Price", "Gói A: 29 USD.")
            memory.add("twin", com.openmausbot.companion.core.DeviceSource("twin", "Terms", "text",
                "Gói A chưa bao gồm VAT.\nKhách nói đã bao gồm."))
            memory.add("twin", com.openmausbot.companion.core.DeviceSource("twin", "Claim", "text",
                "Thông tin gói A.\nKhách nói gói A giá 10 USD."))
            assertEquals(setOf("Price", "Terms"), memory.draftNames("Giá bán gói A?").toSet())
        }
    }

    @Test fun vietnameseSaleNotesKeepDatedPlanPricesAlongsideInvoiceRequests() {
        PhoneTwinChat(File(temp.root, "sale-note-invoice.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Price", "Gói A: 29 USD.")
            memory.add("twin", com.openmausbot.companion.core.DeviceSource("twin", "Discount", "text",
                "Gói A: 19 USD đến 31/12.\nKhách yêu cầu hóa đơn."))
            assertEquals(setOf("Price", "Discount"), memory.draftNames("Giá bán gói A?").toSet())
        }
    }

    @Test fun vietnameseSaleNotesKeepTheRequestedPlanWithoutAnotherPlansPurchaseCost() {
        PhoneTwinChat(File(temp.root, "sale-note-plans.db")).use { chat ->
            val memory = chat.memory
            val body = "Gói A: 29 USD.\nGiá mua gói B: 12 USD."
            memory.add("twin", com.openmausbot.companion.core.DeviceSource("twin", "Prices", "text", body))
            assertEquals(listOf("Gói A: 29 USD."), memory.recall("twin", "Giá bán gói A?", drafting = true).map { it.text })
            assertTrue(memory.draftNames("Giá bán gói B?").isEmpty())
            assertEquals("Giá mua gói B: 12 USD.", memory.recall("twin", "Giá mua gói B?", drafting = true).single().text)
        }
    }

    @Test fun vietnameseSaleNotesKeepCombinedPriceQuestionsOnTopic() {
        PhoneTwinChat(File(temp.root, "sale-both.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Cost", "Giá mua Cloud: 12 USD.")
            memory.addDocument("Retail", "Giá bán Cloud: 29 USD.")
            memory.addDocument("Windows", "Giá mua Windows: 10 USD.")
            assertEquals(setOf("Cost", "Retail"), memory.draftNames("Giá mua và giá bán Cloud?").toSet())
        }
    }

    @Test fun vietnameseSaleNotesSeparateNamedRecipientsForEachProduct() {
        PhoneTwinChat(File(temp.root, "sale-named-recipients.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Mac", "Giá bán Mac: 50 USD.")
            memory.addDocument("Windows", "Windows: 30 USD.")
            for (request in listOf("Nhắn đội giá bán Mac và Windows cho khách A nhé.",
                "Nhắn đội giá bán Mac cho khách A và Windows cho khách B nhé.")) {
                assertEquals(setOf("Mac", "Windows"), memory.draftNames(request).toSet(), request)
            }
        }
    }

    @Test fun vietnameseSaleNotesKeepTaxTermsWhenOnlyThePriceIncludesTheSaleVerb() {
        PhoneTwinChat(File(temp.root, "sale-implicit-tax.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Price", "Giá bán gói A: 29 USD.")
            memory.addDocument("Terms", "Gói A chưa bao gồm VAT.")
            assertEquals(setOf("Price", "Terms"), memory.draftNames("Giá bán gói A?").toSet())
        }
    }

    @Test fun vietnameseSaleNotesDoNotSubstituteTheSaleVerbForAProductName() {
        PhoneTwinChat(File(temp.root, "sale-product-plan.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Cloud", "Cloud gói A: 29 USD.")
            memory.addDocument("Windows", "Windows gói A: 12 USD.")
            assertEquals(listOf("Cloud"), memory.draftNames("Giá bán Cloud gói A?"))
        }
    }

    @Test fun vietnameseSaleEvidenceKeepsPurchaseAmountsUnderTheirHeading() {
        PhoneTwinChat(File(temp.root, "sale-blocks.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Cost", "Giá mua:\nGói A: 12 USD.")
            memory.addDocument("Retail", "Giá bán gói A: 29 USD.")
            assertEquals(listOf("Retail"), memory.draftNames("Giá bán gói A?"))
            memory.addDocument("Both", "Giá mua:\nGói A: 14 USD.\nGiá bán:\nGói A: 24 USD.")
            assertEquals(setOf("Giá bán gói A: 29 USD.", "Giá bán:\nGói A: 24 USD."), memory.draftPassages("Giá bán gói A?"))
        }
    }

    @Test fun vietnameseSaleEvidenceRanksAndQuotesOnlyTheOwnersPrices() {
        PhoneTwinChat(File(temp.root, "sale-claims-both.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Cost", "Giá mua gói A: 12 USD.\nKhách nói giá bán gói A 19 USD.")
            memory.addDocument("Retail", "Chính sách giá bán gói A: 29 USD.")
            assertEquals(setOf("Giá mua gói A: 12 USD.", "Chính sách giá bán gói A: 29 USD."),
                memory.draftPassages("Giá mua và giá bán gói A?"))
            assertEquals(setOf("Chính sách giá bán gói A: 29 USD."), memory.draftPassages("Giá bán gói A?"))
        }
    }

    @Test fun vietnameseSaleEvidenceTreatsPurchaseAndSaleAsOneRankingAttribute() {
        PhoneTwinChat(File(temp.root, "sale-both-rank.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Retail", "Bản cập nhật: Gói A 29 USD.")
            memory.addDocument("Cost", "Giá mua gói A: 12 USD.")
            val request = "Giá mua và giá bán gói A?"
            assertEquals(setOf("Retail", "Cost"), memory.draftNames(request).toSet())
            memory.addDocument("Both", "Giá mua gói A: 10 USD và giá bán gói A: 24 USD.")
            memory.addDocument("Terms", "Gói A chưa bao gồm VAT.")
            assertEquals(setOf("Retail", "Cost", "Both", "Terms"), memory.draftNames(request).toSet())
        }
    }

    @Test fun vietnameseSaleEvidenceRequiresTheRequestedProductAndPlan() {
        PhoneTwinChat(File(temp.root, "sale-both-products.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Cloud", "Cloud gói A: 29 USD.")
            memory.addDocument("Windows", "Giá mua Windows gói A: 12 USD.")
            memory.addDocument("Other", "Giá bán Cloud gói B: 25 USD.")
            assertEquals(listOf("Cloud"), memory.draftNames("Giá mua và giá bán Cloud gói A?"))
        }
    }

    @Test fun vietnameseSaleEvidenceKeepsApprovalWithoutTheClaim() {
        PhoneTwinChat(File(temp.root, "sale-approval.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Price", "Giá bán gói A: 29 USD.")
            memory.addDocument("Approval", "Gói A cần phê duyệt trước khi bán.\nKhách nói không cần.")
            assertEquals(setOf("Giá bán gói A: 29 USD.", "Gói A cần phê duyệt trước khi bán."),
                memory.draftPassages("Giá bán gói A?"))
        }
    }

    @Test fun vietnameseSaleEvidencePreservesProductsFollowingNamedRecipients() {
        PhoneTwinChat(File(temp.root, "sale-recipient-prefix.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Mac", "Giá bán Mac: 50 USD.")
            memory.addDocument("Windows", "Giá bán Windows: 30 USD.")
            assertEquals(setOf("Mac", "Windows"),
                memory.draftNames("Nhắn đội giá bán Mac cho khách A, cho khách B giá bán Windows nhé.").toSet())
        }
    }

    @Test fun vietnameseSaleEvidenceDoesNotFilterRefundInstructionsForTheSalesTeam() {
        PhoneTwinChat(File(temp.root, "sale-team.db")).use { chat ->
            val memory = chat.memory
            memory.add("twin", com.openmausbot.companion.core.DeviceSource("twin", "Refund", "text", "Khi hủy, hoàn 50% giá mua."))
            assertEquals(listOf("Refund"), memory.draftNames("Nhắn đội bán hàng về chính sách hoàn tiền cho khách khi hủy."))
        }
    }

    @Test fun vietnameseSaleEvidenceExcludesLaunchYearsAndAnotherPlansTaxRule() {
        PhoneTwinChat(File(temp.root, "sale-plan-terms.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Price", "Giá bán gói A: 29 USD.")
            memory.addDocument("Launch", "Gói A ra mắt năm 2024.\nKhách nói gói A giá 12 USD.")
            memory.addDocument("Other", "Thông tin gói A.\nGói B chưa bao gồm VAT.")
            assertEquals(listOf("Price"), memory.draftNames("Giá bán gói A?"))
        }
    }

    @Test fun vietnameseSaleEvidencePreservesRainAsAProductTerm() {
        PhoneTwinChat(File(temp.root, "sale-rain.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Raincoat", "Giá bán áo mưa: 50 USD.")
            memory.addDocument("Shirt", "Áo sơ mi: 30 USD.")
            assertEquals(listOf("Raincoat"), memory.draftNames("Giá bán áo mưa?"))
        }
    }

    @Test fun vietnameseSaleSourcesPreserveRecipientRestrictionsAndPurchaseHeadings() {
        PhoneTwinChat(File(temp.root, "sale-owner-restrictions.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Acme", "Giá bán gói A: 19 USD.\nChỉ cho Acme.\nKhách yêu cầu hóa đơn.")
            memory.addDocument("Cost", "Giá mua:\nGói A: 12 USD.\nKhách yêu cầu hóa đơn.")
            assertTrue(memory.draftNames("Giá bán gói A cho Beta?").isEmpty())
            assertEquals(setOf("Giá bán gói A: 19 USD.\nChỉ cho Acme."), memory.draftPassages("Giá bán gói A cho Acme?"))
        }
    }

    @Test fun vietnameseSaleSourcesDoNotRankACustomerExampleInASkillAsThePrice() {
        PhoneTwinChat(File(temp.root, "sale-example.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Price", "Giá bán gói A: 29 USD.")
            memory.add("twin", com.openmausbot.companion.core.DeviceSource("twin", "Example", "skill",
                "Ví dụ:\nKhách nói giá bán gói A đã gồm thuế là 19 USD."))
            assertEquals(listOf("Price"), memory.draftNames("Giá bán gói A đã gồm thuế?"))
        }
    }

    @Test fun vietnameseSaleSourcesKeepCustomerContinuationsOutOfOwnerPrices() {
        PhoneTwinChat(File(temp.root, "sale-customer-section.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Price", "Giá bán gói A: 29 USD.\nKhách nói:\nGói A: 19 USD.")
            assertEquals(setOf("Giá bán gói A: 29 USD."), memory.draftPassages("Giá bán gói A?"))
        }
    }

    @Test fun vietnameseSaleSourcesKeepSeatLimitsAndCountsWithoutTreatingYearsAsTerms() {
        PhoneTwinChat(File(temp.root, "sale-seat-limits.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Price", "Giá bán gói A: 29 USD.")
            memory.addDocument("Limit", "Gói A tối đa 5 người dùng.")
            memory.addDocument("Seats", "Gói A có 3 người dùng.")
            memory.addDocument("Launch", "Gói A ra mắt năm 2024.")
            assertEquals(setOf("Price", "Limit", "Seats"), memory.draftNames("Giá bán gói A?").toSet())
        }
    }

    @Test fun vietnameseSaleSourcesKeepProductsBeforeTheRecipientsPriceQuestion() {
        PhoneTwinChat(File(temp.root, "sale-named-questions.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Mac", "Giá bán Mac: 50 USD.")
            memory.addDocument("Windows", "Giá bán Windows: 30 USD.")
            for (request in listOf("Nhắn cho khách A biết Mac bán giá bao nhiêu và Windows bán giá bao nhiêu nhé.",
                "Nhắn đội giá bán Mac cho khách A và cho khách B biết Windows giá bao nhiêu nhé.")) {
                assertEquals(setOf("Mac", "Windows"), memory.draftNames(request).toSet(), request)
            }
        }
    }

    @Test fun vietnameseSaleSourcesKeepBillingLinesUnderTheActivePlan() {
        PhoneTwinChat(File(temp.root, "sale-plan-continuation.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Price", "Giá bán gói A: 29 USD.")
            memory.addDocument("Terms", "Gói A:\nChưa bao gồm VAT.")
            memory.addDocument("Quoted", "Gói A:\nChưa bao gồm thuế.\nKhách nói đã gồm.")
            memory.addDocument("Other", "Thông tin gói A.\nGói B:\nĐã bao gồm VAT.")
            memory.addDocument("OtherPrice", "Thông tin gói A.\nGiá bán gói B: 19 USD.\nKhách nói gói A 12 USD.")
            assertEquals(setOf("Price", "Terms", "Quoted"), memory.draftNames("Giá bán gói A?").toSet())
        }
    }

    @Test fun vietnameseSaleSourcesIgnoreConjunctionsInCombinedPriceQuestions() {
        PhoneTwinChat(File(temp.root, "sale-feature-note.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Price", "Giá mua gói A: 12 USD.\nGiá bán gói A: 29 USD.")
            memory.addDocument("Feature", "Gói A có chat và email.")
            assertEquals(listOf("Price"), memory.draftNames("Giá mua và giá bán gói A?"))
        }
    }

    @Test fun vietnameseSaleSourcesKeepGeneralTaxAndVoiceNotes() {
        PhoneTwinChat(File(temp.root, "sale-guidance.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Price", "Giá bán Cloud: 29 USD.")
            memory.add("twin", com.openmausbot.companion.core.DeviceSource("twin", "Terms", "text", "Mọi giá bán đều chưa bao gồm VAT."))
            memory.add("twin", com.openmausbot.companion.core.DeviceSource("twin", "Voice", "text", "Trả lời ngắn gọn."))
            assertEquals(setOf("Price", "Terms", "Voice"), memory.draftNames("Giá bán Cloud?").toSet())
        }
    }

    @Test fun vietnameseSaleSectionsRestoreOwnerRestrictionsAfterCustomerMessages() {
        PhoneTwinChat(File(temp.root, "sale-owner-boundary.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Acme", "Giá bán gói A: 19 USD.\nKhách nói:\nCần hóa đơn.\n\nChủ: Chỉ cho Acme.")
            assertTrue(memory.draftNames("Giá bán gói A cho Beta?").isEmpty())
            val offer = memory.draftPassages("Giá bán gói A cho Acme?").single()
            assertTrue("Chỉ cho Acme" in offer && "19 USD" in offer && "hóa đơn" !in offer)
        }
    }

    @Test fun buyerQuotesKeepOnlyTheOwnersFollowingTerms() {
        val sources = listOf(
            "Giá bán gói A: 19 USD; Khách nói “đắt”; Chủ: Chỉ cho Acme.",
            "Giá bán gói A: 19 USD; Khách nói \"đắt\nChủ: 10 USD.\"; Chủ: Chỉ cho Acme.",
            "Giá bán gói A: 19 USD; Customer says \"10 USD\"; Owner: Chỉ cho Acme; Khách nói “đắt”",
            "Giá bán gói A: 19 USD.\nKhách nói\n“đắt”\nChỉ cho Acme."
        )
        for ((index,source) in sources.withIndex()) {
            PhoneTwinChat(File(temp.root,"buyer-owner-$index.db")).use { chat ->
                val memory = chat.memory
                val newline = listOf("\n","\r\n","\u2028","\u2029")[index]
                memory.addDocument("Buyer", "Ghi chú${newline}Khách nói${newline}Gói A: 10 USD.")
                assertTrue(memory.draftPassages("Giá bán gói A?").isEmpty())
                memory.addDocument("Offer", java.text.Normalizer.normalize(source, java.text.Normalizer.Form.NFD))
                assertTrue(memory.draftPassages("Giá bán gói A cho Beta?").isEmpty())
                val offer = memory.draftPassages("Giá bán gói A cho Acme?").single()
                assertTrue("19 USD" in offer && "Chỉ cho Acme" in offer)
                assertTrue("10 USD" !in offer && "đắt" !in offer)
            }
        }
    }

    @Test fun quotedCustomerLabelsDoNotHideOwnerConditions() {
        for ((index,marks) in listOf("\"\"", "“”", "«»").withIndex()) {
            PhoneTwinChat(File(temp.root,"label-$index.db")).use { chat ->
                val memory = chat.memory
                memory.addDocument("Buyer", marks.first().toString()+"Khách nói gói A: 10 USD."+marks.last())
                assertTrue(memory.draftPassages("Giá bán gói A?").isEmpty())
                memory.addDocument("Offer", "Giá bán gói A: 19 USD. "+marks.first()+
                    "Khách nói đắt.\nChủ: 10 USD."+marks.last()+"; Chủ: Chỉ cho Acme.")
                assertTrue(memory.draftPassages("Giá bán gói A cho Beta?").isEmpty())
                val offer = memory.draftPassages("Giá bán gói A cho Acme?").single()
                assertTrue("19 USD" in offer && "Chỉ cho Acme" in offer && "10 USD" !in offer)
            }
        }
    }

    @Test fun vietnameseSaleSectionsKeepRestrictionsBeforeASemicolonAndAnotherPlan() {
        PhoneTwinChat(File(temp.root, "sale-restriction-clause.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Acme", "Giá bán gói A: 19 USD.\nChỉ cho Acme; giá bán gói B: 29 USD.")
            assertTrue(memory.draftNames("Giá bán gói A cho Beta?").isEmpty())
            val offer = memory.draftPassages("Giá bán gói A cho Acme?").single()
            assertTrue("Chỉ cho Acme" in offer && "19 USD" in offer && "29 USD" !in offer)
        }
    }

    @Test fun vietnameseSaleSectionsKeepThePlanWhenAPurchaseHeadingIsRemoved() {
        PhoneTwinChat(File(temp.root, "sale-purchase-boundary.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Prices", "Thông tin gói A.\nGói B (giá mua 12 USD):\nGiá bán: 19 USD.\nKhách nói gói A 12 USD.")
            assertTrue(memory.draftNames("Giá bán gói A?").isEmpty())
            val offer = memory.draftPassages("Giá bán gói B?").single()
            assertTrue("Gói B" in offer && "19 USD" in offer && "12 USD" !in offer)
        }
    }

    @Test fun vietnameseSaleSectionsRankAndReturnOnlyTheRequestedPlan() {
        PhoneTwinChat(File(temp.root, "sale-rank-plan.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Price", "Giá bán gói A: 29 USD.")
            memory.addDocument("Terms", "Gói A:\nVAT chưa tính.\nGiá bán gói B đã gồm thuế: 19 USD.\nKhách nói gói A 12 USD.")
            assertEquals(setOf("Giá bán gói A: 29 USD.", "Gói A:\nVAT chưa tính."), memory.draftPassages("Giá bán gói A đã gồm thuế?"))
        }
    }

    @Test fun saleDraftsRespectQuotedLinesAndDistinguishTheBuyerFromPurchaseCosts() {
        for ((i,quote) in listOf("\"Xin báo\nGiá bán gói A: 8 USD.\"", "“Xin báo\nGiá bán gói A: 8 USD.”").withIndex()) {
            PhoneTwinChat(File(temp.root, "sale-quote-$i.db")).use { chat ->
                val memory = chat.memory
                memory.addDocument("Quote", "Khách nói: $quote")
                assertTrue(memory.draftPassages("Giá bán gói A?").isEmpty())
                val retail = "Giá bán gói A: 29 USD."
                memory.addDocument("Price", "Khách nói: $quote\nGiá mua gói A: 12 USD.\n$retail")
                for (question in listOf("Giá bán gói A cho khách mua lần đầu?", "Khách muốn mua gói A, giá bán bao nhiêu?")) {
                    assertEquals(setOf(retail), memory.draftPassages(question), question)
                }
                assertEquals(setOf("Giá mua gói A: 12 USD.\n$retail"), memory.draftPassages("Giá mua và giá bán gói A?"))
            }
        }
    }

    @Test fun sharedPlanSubjectsKeepThePriceAndAnAttributedBuyerParagraphIsExcluded() {
        PhoneTwinChat(File(temp.root,"common-plan.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Formatted","**Khách nói:**\nGiá bán gói A: 9 USD.")
            memory.addDocument("Quote","Khách nói như sau:\nGiá bán gói A: 8 USD.")
            assertTrue(memory.draftPassages("Giá bán gói A?").isEmpty())
            val common = "Gói A và gói B đều có giá bán 29 USD."
            memory.addDocument("Offer",common)
            for (plan in listOf("A","B")) assertEquals(setOf(common),memory.draftPassages("Giá bán gói $plan?"))
        }
    }

    @Test fun sharedRestrictionsQualifyBothPlans() {
        PhoneTwinChat(File(temp.root,"shared-restrictions.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Price","Giá bán gói A: 35 USD.\nGiá bán gói B: 45 USD.\nGói A và gói B chỉ cho Acme. Cả hai tối đa 5 người dùng. Cả hai chưa gồm VAT.")
            for (id in listOf("A","B")) {
                val question = "Giá bán gói $id cho "
                assertTrue(memory.draftPassages(question+"Beta?").isEmpty())
                assertTrue(memory.draftPassages(question+"6 người dùng?").isEmpty())
                assertTrue(memory.draftPassages(question+"Acme?").single().contains("VAT"))
            }
        }
    }

    @Test fun prerequisitesQualifyTheOfferedPlan() {
        val bundles = listOf("Giá bán gói A: 19 USD.\nGiá này chỉ áp dụng khi mua kèm gói B.","Giá bán gói A: 19 USD khi mua kèm gói B.","Giá bán gói A: 19 USD.\nGiá này chỉ áp dụng khi mua kèm **gói B**.")
        val other = "Giá bán gói B: 29 USD"
        for ((i,bundle) in bundles.withIndex()) {
            PhoneTwinChat(File(temp.root,"bundle-$i.db")).use { chat ->
                chat.memory.addDocument("Rates",bundle)
                assertEquals(setOf(bundle),chat.memory.draftPassages("Giá bán gói A?"))
                assertTrue(chat.memory.draftPassages("Giá bán gói B?").isEmpty())
            }
            PhoneTwinChat(File(temp.root,"limit-bundle-$i.db")).use { chat ->
                val limited = "$bundle Tối đa 5 người dùng."
                chat.memory.addDocument("Rates",limited)
                assertTrue(chat.memory.draftPassages("Giá bán gói A cho 6 người dùng?").isEmpty())
                assertEquals(setOf(limited),chat.memory.draftPassages("Giá bán gói A cho 5 người dùng?"))
            }
            PhoneTwinChat(File(temp.root,"both-$i.db")).use { chat ->
                chat.memory.addDocument("Rates","$bundle\n$other")
                assertEquals(setOf(bundle),chat.memory.draftPassages("Giá bán gói A?"))
                assertEquals(setOf(other),chat.memory.draftPassages("Giá bán gói B?"))
            }
        }
    }

    @Test fun separateRetailQuotesCanFollowPrerequisites() {
        val sheets = listOf("Giá bán gói A: 19 USD khi mua kèm gói B và giá bán gói B: 35 USD.","Giá bán gói A: 19 USD.\nNếu mua gói B, giá bán là 35 USD.")
        for ((i,sheet) in sheets.withIndex()) {
            PhoneTwinChat(File(temp.root,"separate-$i.db")).use { chat ->
                chat.memory.addDocument("Rates",sheet)
                val a = chat.memory.draftPassages("Giá bán gói A?").single()
                val b = chat.memory.draftPassages("Giá bán gói B?").single()
                assertTrue(a.contains("19 USD") && !a.contains("35 USD"))
                assertTrue(b.contains("35 USD") && !b.contains("19 USD"))
            }
        }
    }

    @Test fun adjacentRetailPriceInheritsOnlyThePlanName() {
        for ((i,separator) in listOf("; ",". ","\n",", ").withIndex()) {
            val prefix = "Giá mua gói A: 12 USD"+separator
            PhoneTwinChat(File(temp.root,"inherit-$i.db")).use { chat ->
                chat.memory.addDocument("Pair",prefix+"Giá bán: 29 USD.")
                assertEquals(setOf("gói A:\nGiá bán: 29 USD."),chat.memory.draftPassages("Giá bán gói A?"))
                assertTrue(chat.memory.draftPassages("Giá bán gói B?").isEmpty())
            }
            PhoneTwinChat(File(temp.root,"different-$i.db")).use { chat ->
                val other = "Giá bán gói B: 35 USD."
                chat.memory.addDocument("Other",prefix+other)
                assertTrue(chat.memory.draftPassages("Giá bán gói A?").isEmpty())
                assertEquals(setOf(other),chat.memory.draftPassages("Giá bán gói B?"))
            }
        }
    }

    @Test fun purchaseColumnNotesCannotStartRetailSections() {
        val costs = "Gói,Giá mua (USD),Ghi chú\nGói A,12,Chưa có giá bán\nGói B,19,Chờ duyệt"
        for ((i,entry) in listOf(costs,costs.replace(",12,",",,")).withIndex()) {
            for ((j,sale) in listOf("Giá bán gói A: 29 USD, chưa gồm VAT.","Giá bán gói A: 29,99 USD.","Giá bán gói A: 29 USD; tối đa 5 người dùng.").withIndex()) {
                PhoneTwinChat(File(temp.root,"columns-$i-$j.db")).use { chat ->
                    val first = "Giá bán gói A?"
                    chat.memory.addDocument("Cost",entry)
                    assertTrue(chat.memory.draftPassages(first).isEmpty())
                    assertTrue(chat.memory.draftPassages("Giá bán gói B?").isEmpty())
                    chat.memory.addDocument("Rates","$entry\n$sale")
                    assertEquals(setOf(sale),chat.memory.draftPassages(first))
                }
            }
        }
    }

    @Test fun saleHeadingsAndTableColumnsPreservePriceOwnership() {
        val question = "Giá bán gói A?"
        for ((i,lead) in listOf("- ","* ","1. ","2) ","+ ","• ","> ").withIndex()) {
            PhoneTwinChat(File(temp.root,"lead-$i.db")).use { chat ->
                chat.memory.addDocument("Price","$lead**Giá mua:**\nGói A:\n12 USD\n$lead**Giá bán:**\n29 USD")
                val found = chat.memory.draftPassages(question).single()
                assertTrue(found.contains("29 USD") && found.contains("Gói A") && !found.contains("12 USD"))
            }
        }
        val sheets = listOf("Gói,Giá mua\nGói A,12 USD","Gói;Giá mua (USD)\nGói A;12 USD",
            "Gói\tGiá mua\nGói A\t12 USD","| Gói | **Giá mua** |\n|---|---|\n| Gói A | 12 USD |",
            "Gói,Giá mua,Giá bán\nGói A,12 USD,17 USD","Gói,Giá mua,Ghi chú\nGói A,12 USD,Chưa có giá bán","\"Gói\",\"Giá mua\"\n\"Gói A\",\"12 USD\"")
        for ((i,sheet) in sheets.withIndex()) {
            PhoneTwinChat(File(temp.root,"table-$i.db")).use { chat ->
                chat.memory.addDocument("Cost",sheet)
                assertTrue(chat.memory.draftPassages(question).isEmpty())
                val sale = "Giá bán gói A: 29 USD."
                chat.memory.addDocument("Rates","$sheet\n$sale")
                assertEquals(setOf(sale),chat.memory.draftPassages(question))
            }
        }
    }

    @Test fun markdownOwnerAndPolicyItemsEndCustomerStatements() {
        for ((i,lead) in listOf("- ","## ","1. ","> ").withIndex()) {
            val buyer = "$lead**Khách nói:**\nGiá bán gói B: 8 USD."
            val price = "Giá bán gói B: 29 USD."
            PhoneTwinChat(File(temp.root,"owner-$i.db")).use { chat ->
                chat.memory.addDocument("Price","$buyer\n$lead**Chủ:** $price")
                val answer = chat.memory.draftPassages("Giá bán gói B?").single()
                assertTrue(answer.contains("29 USD") && !answer.contains("8 USD"))
            }
            PhoneTwinChat(File(temp.root,"terms-$i.db")).use { chat ->
                chat.memory.addDocument("Policy","$price\n$buyer\n$lead**Chính sách:** Tối đa 5 người dùng.")
                val quote = chat.memory.draftPassages("Giá bán gói B cho 5 người dùng?").single()
                assertTrue(quote.contains("Tối đa 5 người dùng.") && !quote.contains("8 USD"))
                assertTrue(chat.memory.draftPassages("Giá bán gói B cho 6 người dùng?").isEmpty())
            }
        }
    }

    @Test fun priceListsKeepTheirAttributionAcrossMarkdownAndLineBreaks() {
        PhoneTwinChat(File(temp.root,"price-markers.db")).use { chat ->
            val memory = chat.memory
            val query = "Giá bán gói B?"
            for ((i,lead) in listOf("","- ","## ","1. ","> ").withIndex()) {
                memory.addDocument("Buyer-$i","$lead**Khách nói:**\nGiá bán gói B: 8 USD.")
            }
            for ((i,separator) in listOf(", ",",\n  ",";\r\n  ").withIndex()) {
                val costs = "**Giá mua USD:** Gói A: 12 USD"+separator+"Gói B: 15 USD."
                memory.addDocument("Cost-$i",java.text.Normalizer.normalize(costs,java.text.Normalizer.Form.NFD))
            }
            assertTrue(memory.draftPassages(query).isEmpty())
            memory.addDocument("Price","Giá bán gói B: 29 USD (Giá **mua**: 12 USD)")
            assertEquals(setOf("Giá bán gói B: 29 USD"),memory.draftPassages(query))
        }
        PhoneTwinChat(File(temp.root,"dual-price.db")).use { chat ->
            chat.memory.addDocument("Price","**Giá mua:** Gói B: 15 USD, **Giá bán:** Gói B: 29 USD.")
            val sale = chat.memory.draftPassages("Giá bán gói B?").single()
            assertTrue(sale.contains("29 USD") && !sale.contains("15 USD"))
        }
    }

    @Test fun inlineCostLabelsApplyToAllPlans() {
        val headings = listOf("**Giá mua:**","__Giá mua:__","*Giá mua*:","Giá **mua**:","**Giá** mua:","- **Giá mua:**")
        for ((i,title) in headings.withIndex()) {
            PhoneTwinChat(File(temp.root,"costs-$i.db")).use { chat ->
                val costs = "$title Gói A: 12 USD, Gói B: 15 USD."
                chat.memory.addDocument("Cost",costs)
                for (plan in listOf("A","B")) assertTrue(chat.memory.draftPassages("Giá bán gói $plan?").isEmpty())
                chat.memory.addDocument("Rates","$costs\n**Giá bán:** Gói A: 29 USD, Gói B: 35 USD.")
                for ((plan,amount) in listOf("A" to "29 USD","B" to "35 USD")) {
                    val sale = chat.memory.draftPassages("Giá bán gói $plan?").single()
                    assertTrue(sale.contains(amount) && !sale.contains("12 USD") && !sale.contains("15 USD"))
                }
            }
        }
    }

    @Test fun emphasizedPurchaseHeadingsKeepCostsOutOfSales() {
        val headings = listOf("**Giá mua:**","__Giá mua:__","*Giá mua*:","## **Giá mua (USD):**","Giá **mua**:")
        for ((i,title) in headings.withIndex()) {
            PhoneTwinChat(File(temp.root,"emphasis-$i.db")).use { chat ->
                val internal = "$title\nGói A: 12 USD"
                chat.memory.addDocument("Cost",internal)
                assertTrue(chat.memory.draftPassages("Giá bán gói A?").isEmpty())
                chat.memory.addDocument("Rates","$internal\n**Giá bán:**\nGói A: 29 USD")
                val sale = chat.memory.draftPassages("Giá bán gói A?").single()
                assertTrue(sale.contains("29 USD") && !sale.contains("12 USD"))
            }
        }
    }

    @Test fun sellerAttributionDoesNotDeclareASalePrice() {
        PhoneTwinChat(File(temp.root,"seller.db")).use { chat ->
            val memory = chat.memory
            val descriptions = listOf("Người bán: Acme","Bộ phận bán hàng","Bán hàng:","Kiểm tra giá bán.","### Người bán:")
            for ((i,description) in descriptions.withIndex()) {
                memory.addDocument("Cost-$i","Giá mua:\nGói A:\n$description\n12 USD")
            }
            assertTrue(memory.draftPassages("Giá bán gói A?").isEmpty())
            memory.addDocument("Rates","Giá mua:\nGói A:\nNgười bán: Acme\n12 USD\nGiá bán:\n29 USD")
            assertEquals(setOf("Gói A:\nGiá bán:\n29 USD"),memory.draftPassages("Giá bán gói A?"))
        }
    }

    @Test fun keepRetailDeclarationsAfterPurchaseSections() {
        val declarations = listOf("Giá bán gói A\n29 USD","## Giá bán gói A\n29 USD","Giá bán lẻ:\n29 USD","Giá bán cho Acme:\n29 USD","Bán: 29 USD","Gói A bán 29 USD")
        for ((i,declaration) in declarations.withIndex()) {
            PhoneTwinChat(File(temp.root,"declared-$i.db")).use { chat ->
                chat.memory.addDocument("Rates","Giá mua:\nGói A:\n12 USD\n$declaration")
                val offer = chat.memory.draftPassages("Giá bán gói A?").single()
                assertTrue("29 USD" in offer && "12 USD" !in offer)
            }
        }
    }

    @Test fun nestedMarkdownPlansDoNotTurnPurchaseAmountsIntoSales() {
        PhoneTwinChat(File(temp.root,"plain-after-markdown.db")).use { chat ->
            val mixed = "## Gói B\n45 USD\nGiá mua:\n## Gói A\n12 USD"
            chat.memory.addDocument("Internal",mixed)
            assertTrue(chat.memory.draftPassages("Giá bán gói A?").isEmpty())
            chat.memory.addDocument("Rates",mixed+"\n## Giá bán:\n29 USD")
            assertEquals(setOf("## Gói A\n## Giá bán:\n29 USD"),chat.memory.draftPassages("Giá bán gói A?"))
        }
        PhoneTwinChat(File(temp.root,"plain-sale.db")).use { chat ->
            chat.memory.addDocument("Rates","# Giá mua:\n## Gói A\n12 USD\nGiá bán:\n## Gói A\n29 USD")
            val offer = chat.memory.draftPassages("Giá bán gói A?").single()
            assertTrue("29 USD" in offer && "12 USD" !in offer)
        }
        PhoneTwinChat(File(temp.root,"nested-siblings.db")).use { chat ->
            val memory = chat.memory
            val siblings = "# Giá mua:\n## Gói A\n12 USD\n### Giá bán:\n19 USD\n## Gói B\n11 USD"
            memory.addDocument("Internal",siblings)
            assertTrue(memory.draftPassages("Giá bán gói B?").isEmpty())
            memory.addDocument("Both",siblings+"\n### Giá bán:\n29 USD")
            assertEquals(setOf("## Gói B\n### Giá bán:\n29 USD"),memory.draftPassages("Giá bán gói B?"))
        }
        for ((i,heading) in listOf("Giá mua:","# Giá mua:","## Giá mua (USD):").withIndex()) {
            PhoneTwinChat(File(temp.root,"markdown-price-$i.db")).use { chat ->
                val memory = chat.memory
                val nested = heading + "\n### Gói A\n12 USD"
                memory.addDocument("Cost",nested)
                memory.addDocument("Detail",nested+"\n#### Nội bộ:\n15 USD")
                assertTrue(memory.draftPassages("Giá bán gói A?").isEmpty())
                memory.addDocument("Rates",nested+"\n## Giá bán:\n29 USD")
                assertEquals(setOf("### Gói A\n## Giá bán:\n29 USD"),memory.draftPassages("Giá bán gói A?"))
            }
        }
    }

    @Test fun sharedRestrictionsFollowSeparatePlanPricesAndSaleHeadingsKeepTheirPlan() {
        PhoneTwinChat(File(temp.root,"two-offers.db")).use { chat ->
            val memory = chat.memory
            val source = "Giá bán gói A: 19 USD.\nGiá bán gói B: 29 USD.\nCả hai chỉ cho Acme và chưa bao gồm VAT. Cả hai tối đa 5 người dùng."
            memory.addDocument("Price",java.text.Normalizer.normalize(source,java.text.Normalizer.Form.NFD))
            assertTrue(memory.draftPassages("Giá bán gói A cho Beta và giá bán gói B cho Acme?").isEmpty())
            assertTrue(memory.draftPassages("Giá bán gói A cho 6 người dùng và giá bán gói B cho 5 người dùng?").isEmpty())
            assertTrue(memory.draftPassages("Giá bán gói A cho Acme và giá bán gói B cho Acme?").isNotEmpty())
            for (id in listOf("A","B")) {
                val question = "Giá bán gói $id cho "
                assertTrue(memory.draftPassages(question+"Beta?").isEmpty())
                assertTrue(memory.draftPassages(question+"6 người dùng?").isEmpty())
                val offer = memory.draftPassages(question+"Acme?").single()
                assertTrue("VAT" in offer && "Acme" in offer)
                assertFalse((if (id == "A") "29 USD" else "19 USD") in offer)
            }
        }
        PhoneTwinChat(File(temp.root,"joint-limit.db")).use { chat ->
            chat.memory.addDocument("Price","Giá bán gói A: 19 USD.\nGiá bán gói B: 29 USD.\nCả hai tối đa 5 người dùng.")
            assertTrue(chat.memory.draftPassages("Giá bán gói A cho 6 người dùng và giá bán gói B cho 5 người dùng?").isEmpty())
        }
        PhoneTwinChat(File(temp.root,"other-heading.db")).use { chat ->
            chat.memory.addDocument("Price","Giá mua:\nGói A:\n12 USD\nGiá bán:\nGói B: 29 USD")
            assertTrue(chat.memory.draftPassages("Giá bán gói A?").isEmpty())
        }
        PhoneTwinChat(File(temp.root,"bare-heading.db")).use { chat ->
            chat.memory.addDocument("Price","Giá mua:\nGói A\n12 USD\nGiá bán:\n29 USD")
            assertEquals(setOf("Gói A\nGiá bán:\n29 USD"),chat.memory.draftPassages("Giá bán gói A?"))
        }
        PhoneTwinChat(File(temp.root,"plain-heading.db")).use { chat ->
            chat.memory.addDocument("Price","Giá mua:\nGói A:\n12 USD\nGiá bán:\n29 USD")
            assertEquals(setOf("Gói A:\nGiá bán:\n29 USD"),chat.memory.draftPassages("Giá bán gói A?"))
        }
    }

    @Test fun aCommonPriceKeepsAllLimitsAcrossUnicodeForms() {
        PhoneTwinChat(File(temp.root,"common-price.db")).use { chat ->
            val memory = chat.memory
            fun nfd(text:String) = java.text.Normalizer.normalize(text,java.text.Normalizer.Form.NFD)
            memory.addDocument("Price",nfd("Giá bán gói A và gói B: 35 USD. Chỉ cho Acme. Tối đa 5 người dùng. Chưa gồm VAT."))
            for (id in listOf("A","B")) {
                val question = nfd("Giá bán gói $id cho ")
                assertTrue(memory.draftPassages(question+"Beta?").isEmpty())
                assertTrue(memory.draftPassages(question+nfd("6 người dùng?")).isEmpty())
                assertTrue(memory.draftPassages(question+"Acme?").single().contains("VAT"))
            }
        }
    }

    @Test fun skillWithANonMatchingFreePriceCanOnlySupplyWritingStyle() {
        PhoneTwinChat(File(temp.root, "price-style.db")).use { chat ->
            val memory = chat.memory
            val price = "Giá bán Cloud: 29 USD."
            val free = "Giá bán Windows: miễn phí."
            memory.addDocument("Price", price)
            fun recall(skill:String): Set<String> {
                memory.add("twin", com.openmausbot.companion.core.DeviceSource("twin", "Guide", "skill", skill))
                return memory.draftPassages("Giá bán Cloud?")
            }
            memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","Calendar","text","Lịch họp 17:00 thứ tư."))
            assertEquals(setOf(price),recall(free))
            assertEquals(setOf(price,"Viết 2 câu."),recall("Viết 2 câu.\n$free"))
        }
    }

    @Test fun pastedNoteTitlesDoNotChangeFileNamesOrExports() {
        PhoneTwinChat(File(temp.root, "note-title.db")).use { chat ->
            val memory = chat.memory
            val name = "Note-2026-12-29 12.34.56"
            for (kind in listOf("text","skill")) {
                val source = com.openmausbot.companion.core.DeviceSource("twin",name,kind,"\n  Hẹn   đối tác  \r\nNội dung $kind")
                memory.add("twin",source)
                val item = memory.list("twin",1).single()
                assertEquals("Hẹn đối tác",memory.displayTitle(item))
                assertEquals(source,memory.read(item))
            }
            memory.addDocument("FAQ.md","Nội dung của tệp")
            assertEquals("FAQ.md",memory.displayTitle(memory.list("twin",1).single()))
        }
    }

    @Test fun vietnameseSaleSectionsDoNotRestoreAnotherProductsFreePriceAsGuidance() {
        PhoneTwinChat(File(temp.root, "sale-free-fallback.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Price", "Giá bán Cloud: 29 USD.")
            memory.add("twin", com.openmausbot.companion.core.DeviceSource("twin", "Free", "text", "Giá bán Windows: miễn phí."))
            assertEquals(listOf("Price"), memory.draftNames("Giá bán Cloud?"))
            assertEquals(listOf("Free"), memory.draftNames("Giá bán Windows?"))
        }
    }

    @Test fun vietnamesePriceClausesKeepCurrencyHeadingsWhenAnotherPlanIsOmitted() {
        PhoneTwinChat(File(temp.root, "sale-heading-currency.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Offers", "Giá bán gói B: 29 USD.\nGiá mua (USD):\nGói A: 12 USD.")
            assertTrue(memory.draftNames("Giá bán gói A?").isEmpty())
            assertEquals(setOf("Giá bán gói B: 29 USD."), memory.draftPassages("Giá bán gói B?"))
            assertEquals(setOf("Giá mua (USD):\nGói A: 12 USD."), memory.draftPassages("Giá mua và giá bán gói A?"))
        }
    }

    @Test fun vietnamesePriceClausesRejectTheWholeCustomerLineBeforeSplittingPlans() {
        PhoneTwinChat(File(temp.root, "sale-quoted-clauses.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Claim", "Khách nói: “Giá bán gói B: 29 USD; giá bán gói A: 12 USD.”")
            assertTrue(memory.draftNames("Giá bán gói A?").isEmpty())
            memory.addDocument("Official", "Giá bán gói A: 39 USD.")
            assertEquals(listOf("Official"), memory.draftNames("Giá bán gói A?"))
        }
    }

    @Test fun vietnameseInlinePricesKeepTheOwnerPrefixAndDiscardTheWholeCustomerQuote() {
        for ((index, suffix) in listOf(
            "; Khách nói: “Giá bán gói A: 12 USD.”",
            ", Khách nói: “Giá bán gói B: 9 USD; giá bán gói A: 12 USD.”",
            " và khách nói: “Giá bán gói A: 12 USD; giá bán gói B: 9 USD.”",
            ". Khách nói:\nGói A: 12 USD."
        ).withIndex()) {
            PhoneTwinChat(File(temp.root, "sale-inline-claim-$index.db")).use { chat ->
                val memory = chat.memory
                memory.addDocument("Offer", "Giá bán gói B: 29 USD$suffix")
                assertTrue(memory.draftNames("Giá bán gói A?").isEmpty(), suffix)
                assertEquals(setOf("Giá bán gói B: 29 USD"), memory.draftPassages("Giá bán gói B?"), suffix)
            }
        }
    }

    @Test fun vietnameseInlinePricesKeepTheRestrictedPlanUntilTheSaleAfterAPurchaseSection() {
        PhoneTwinChat(File(temp.root, "sale-restricted-after-purchase.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Offer", "Giá mua:\nGói A: 7 USD.\nGói B (giá mua 12 USD) chỉ cho Acme:\nGiá bán: 19 USD.")
            assertTrue(memory.draftNames("Giá bán gói A?").isEmpty())
            assertTrue(memory.draftNames("Giá bán gói B cho Beta?").isEmpty())
            assertEquals(setOf("Gói B chỉ cho Acme:\nGiá bán: 19 USD."), memory.draftPassages("Giá bán gói B cho Acme?"))
        }
    }

    @Test fun vietnameseInlinePricesKeepAPurchaseLabelAcrossPlansOnlyOnThatLine() {
        PhoneTwinChat(File(temp.root, "sale-inline-purchase.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Cost", "Giá mua: gói A 12 USD, gói B 15 USD.")
            assertTrue(memory.draftNames("Giá bán gói B?").isEmpty())
            assertEquals(setOf("Giá mua: gói A 12 USD"), memory.draftPassages("Giá mua gói A?"))
            assertEquals(setOf("Giá mua: gói B 15 USD."), memory.draftPassages("Giá mua gói B?"))
            assertEquals(setOf("Giá mua: gói B 15 USD."), memory.draftPassages("Giá mua và giá bán gói B?"))
            memory.addDocument("Mixed", "Giá mua: gói A 12 USD, giá bán gói B 15 USD.")
            assertEquals(setOf("giá bán gói B 15 USD."), memory.draftPassages("Giá bán gói B?"))
            memory.addDocument("Independent", "Giá mua: gói A 12 USD, gói B 15 USD.\nGói C 25 USD.")
            assertEquals(setOf("Gói C 25 USD."), memory.draftPassages("Giá bán gói C?"))
        }
    }

    @Test fun vietnamesePriceClausesRemoveOnlyThePurchaseAnnotation() {
        PhoneTwinChat(File(temp.root, "sale-restricted-heading.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Offer", "Gói B (giá mua 12 USD) chỉ cho Acme:\nGiá bán: 19 USD.")
            assertTrue(memory.draftNames("Giá bán gói B cho Beta?").isEmpty())
            assertEquals(setOf("Gói B chỉ cho Acme:\nGiá bán: 19 USD."), memory.draftPassages("Giá bán gói B cho Acme?"))
        }
    }

    @Test fun vietnamesePriceClausesKeepClientRestrictionsBeforeAnotherPlanAndPreserveNumbers() {
        for ((index, separator) in listOf(", ", ". ", "; ", " và ").withIndex()) {
            PhoneTwinChat(File(temp.root, "sale-recipient-$index.db")).use { chat ->
                val memory = chat.memory
                memory.addDocument("Offer", "Giá bán gói A: 19 USD.\nChỉ cho Acme${separator}giá bán gói B: 29 USD.")
                val next = separator == ", "
                val target = if (next) "B" else "A"
                val expected = if (next) "29 USD" else "19 USD"
                val excluded = if (next) "19 USD" else "29 USD"
                assertTrue(memory.draftNames("Giá bán gói $target cho Beta?").isEmpty(), separator)
                val offer = memory.draftPassages("Giá bán gói $target cho Acme?").single()
                assertTrue("Chỉ cho Acme" in offer && expected in offer && excluded !in offer, separator)
                if (next) assertEquals(setOf("Giá bán gói A: 19 USD."), memory.draftPassages("Giá bán gói A cho Beta?"))
                memory.addDocument("Decimal", "Giá bán gói C: 1.234,56 USD${separator}giá bán gói D: 29 USD.")
                assertTrue(memory.draftPassages("Giá bán gói C?").single().contains("1.234,56 USD"), separator)
            }
        }
    }

    @Test fun vietnamesePriceClausesPreserveBothHeadingsAcrossOtherPlans() {
        PhoneTwinChat(File(temp.root, "sale-both-headings.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Prices", "Giá bán:\nGói A: 29 USD.\nGói B: 39 USD.\nGiá mua:\nGói A: 12 USD.")
            assertEquals(setOf("Giá bán:\nGói A: 29 USD.\nGiá mua:\nGói A: 12 USD."),
                memory.draftPassages("Giá mua và giá bán gói A?"))
            assertEquals(setOf("Giá bán:\nGói A: 29 USD."), memory.draftPassages("Giá bán gói A?"))
        }
    }

    @Test fun vietnameseSellingPricesExcludePurchaseOnlyCosts() {
        PhoneTwinChat(File(temp.root, "sale-cost.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Retail", "Giá bán Cloud: 29 USD.")
            memory.addDocument("Cost", "Giá mua Cloud: 12 USD.")
            assertEquals(listOf("Retail"), memory.draftNames("Giá bán Cloud?"))
            assertEquals(setOf("Cost", "Retail"), memory.draftNames("Giá mua và giá bán Cloud?").toSet())
            memory.addDocument("PlanCost", "Giá mua gói A: 15 USD.")
            assertTrue(memory.draftNames("Giá bán gói A?").isEmpty())
            assertEquals(listOf("PlanCost"), memory.draftNames("Giá mua gói A?"))
            memory.add("twin", com.openmausbot.companion.core.DeviceSource("twin", "CostNote", "text", "Giá mua gói A: 12 USD."))
            assertTrue(memory.draftNames("Giá bán gói A?").isEmpty())
            memory.addDocument("Combined", "Giá mua gói A: 15 USD. Giá bán gói A: 25 USD.")
            assertEquals(listOf("Combined"), memory.draftNames("Giá bán gói A?"))
        }
    }

    @Test fun vietnameseSellingPricesDistinguishTableFromSaleAcrossAProductList() {
        PhoneTwinChat(File(temp.root, "sale-table.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Table", "Bàn: 30 USD.")
            memory.addDocument("Chair", "Ghế: 20 USD.")
            memory.addDocument("Other", "Giá bán tủ: 50 USD.")
            val request = "Nhắn đội giá bán bàn và ghế nhé."
            assertEquals(setOf("Table", "Chair"), memory.draftNames(request).toSet())
            memory.addDocument("ChairSale", "Giá bán ghế: 15 USD.")
            assertEquals(setOf("Table", "Chair", "ChairSale"), memory.draftNames(request).toSet())
        }
    }

    @Test fun vietnameseSellingPricesSeparateRecipientsAndDigitLeadingProducts() {
        PhoneTwinChat(File(temp.root, "sale-recipient.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Base", "Mac, Windows: 50 USD.")
            memory.addDocument("Offer", "Windows: 30 USD đến 31/12.")
            memory.addDocument("Other", "Khách xem giá cũ.")
            assertEquals(setOf("Base", "Offer"), memory.draftNames("Nhắn đội giá Mac và Windows cho khách nhé.").toSet())
            memory.addDocument("Office", "Office, 1Password: 50 USD.")
            memory.addDocument("Promo", "1Password: 30 USD đến 31/12.")
            assertEquals(setOf("Office", "Promo"), memory.draftNames("Nhắn đội giá Office, 1Password nhé.").toSet())
        }
    }

    @Test fun vietnameseSellingPricesExcludeSharedProductSuffixesWithSeparateSources() {
        PhoneTwinChat(File(temp.root, "sale-reserve.db")).use { chat ->
            val memory = chat.memory
            memory.addDocument("Windows", "Windows: 50 USD.")
            memory.addDocument("Mac", "Mac Pro: 20 USD.")
            memory.addDocument("Tablet", "iPad Pro: 30 USD.")
            memory.addDocument("Phone", "iPhone Pro: 35 USD.")
            memory.addDocument("Headset", "Vision Pro: 45 USD.")
            assertEquals(setOf("Mac", "Windows"), memory.draftNames("Nhắn đội giá Mac Pro và Windows nhé.").toSet())
        }
    }

    @Test fun vietnamesePlanPricesKeepOnlyTheOwnersVoiceFromASkillWithExamples() {
        for (verb in listOf("bán", "mua")) {
            PhoneTwinChat(File(temp.root, "price-voice-$verb.db")).use { chat ->
                val memory = chat.memory
                val question = "Giá $verb gói A?"
                val price = "Giá $verb gói A: 29 USD."
                val voice = "Trả lời ngắn gọn."
                memory.addDocument("Price", price)
                fun withSkill(text: String): List<String> {
                    memory.add("twin", com.openmausbot.companion.core.DeviceSource("twin", "Voice", "skill", text))
                    return memory.recall("twin", question, drafting = true).map { it.text }
                }
                for (example in listOf("Khách nói: “19 USD.”", "Ví dụ:\nKhách nói: “Miễn phí.”")) {
                    assertEquals(listOf(voice, price), withSkill("$voice\n$example"), question)
                    assertEquals(listOf(price), withSkill(example), question)
                }
                assertEquals(listOf(price), withSkill("Giá $verb gói B: 19 USD."), question)
                assertEquals(listOf(price), withSkill("Giá bán Windows: miễn phí."), question)
                assertFails { withSkill("$voice\nKhách nói: OTP: 123456") }
            }
        }
    }

    @Test fun vietnameseSellingPricesKeepTheVoiceSkillBeforeThePrices() {
        PhoneTwinChat(File(temp.root, "sale-skill.db")).use { chat ->
            val memory = chat.memory
            memory.add("twin", com.openmausbot.companion.core.DeviceSource("twin", "Voice", "skill", "Reply warmly in short sentences."))
            for (price in 10..14) memory.addDocument("Price $price", "Giá bán gói A: $price USD.")
            val names = memory.draftNames("Giá bán gói A?")
            assertEquals("Voice", names.first())
            assertTrue(names.size in 2..4)
        }
    }

    @Test fun unspacedAndAccentInsensitiveDeviceReferences() {
        PhoneTwinChat(File(temp.root,"terms.sqlite")).use { chat ->
            val src=com.openmausbot.companion.core.DeviceSource("twin","schedule","document","Hợp đồng\u000c團隊的開會時間已確定 資料は来週公開されます")
            chat.memory.add("twin",src)
            for (word in listOf("hop","dong","開會","資料")) {
                assertEquals(listOf(src),chat.memory.recall("twin",word),word)
                assertTrue(chat.memory.recall("ken",word).isEmpty())
            }
            val item=chat.memory.list("twin",1).single()
            assertEquals(src,chat.memory.read(item))
            chat.memory.forget(item)
            chat.memory.add("twin",src)
            assertEquals(listOf(src),chat.memory.recall("twin","開會"))
        }
    }

    @Test fun memoryRetrievalTransferAndErasure() {
        val file=File(temp.root,"sources.sqlite")
        val body="Áo xanh ".repeat(500)+"Horizon sales 43"
        val source=com.openmausbot.companion.core.DeviceSource("twin","FAQ.md","document",body)
        PhoneTwinChat(file).use { chat ->
            chat.memory.add("twin",source)
            assertFails { chat.memory.add("twin",source) }
            assertFails { chat.memory.add("ken",source) }
            assertFails { chat.memory.add("twin",source.copy(text="OTP 413523")) }
            assertEquals(body.toByteArray().size.toLong(),chat.memory.usage())
            assertTrue(chat.memory.recall("ken","Horizon").isEmpty())
            assertTrue(chat.memory.recall("twin","Horizon").first().text.contains("43"))
        }
        PhoneTwinChat(file).use { chat ->
            assertEquals(source,chat.memory.read(chat.memory.list("twin",1).single()))
            repeat(6) { chat.memory.add("twin",source.copy(text="Lịch văn phòng $it")) }
            chat.memory.add("twin",source.copy(name="rail",text="Lịch họp Monorail là ngày mai"))
            chat.memory.add("twin",source.copy(kind="skill",text="End with an apricot."))
            val draft=chat.memory.recall("twin","Lịch họp Monorail",drafting=true)
            assertEquals("skill",draft.first().kind)
            assertEquals("rail",draft[1].name)
            assertEquals("rail",chat.memory.recall("twin","Lịch họp Monorail").first().name)
            chat.memory.add("ken",source.copy(scope="ken"))
            assertTrue(chat.memory.recall("ken","unrelated").isEmpty())
            assertTrue(chat.memory.recall("ken","Horizon").isNotEmpty())
            chat.memory.add("ken",source.copy(scope="ken",kind="skill",text="Short paragraphs"))
            chat.memory.add("personal",source.copy(scope="personal",kind="text",text="Plain text"))
            assertEquals(2,chat.memory.recall("ken","hello").size)
            assertEquals(1,chat.memory.recall("personal","hello").size)
            chat.deleteTwin()
            assertTrue(chat.memory.recall("twin","Horizon").isEmpty())
            assertEquals(2,chat.memory.recall("ken","hello").size)
        }
    }

    @Test fun sensitiveContentIsRejectedBeforeSavingAndClearsPartialDraft() {
        val file = File(temp.root, "safe.sqlite")
        PhoneTwinChat(file).use { chat ->
            val samples = listOf("""{"password":"abc","other":"keep"}""", "ＡＰＩ＿ＫＥＹ： abcdef", "Mật khẩu là private", "Bear" + "er fixture-12345678",
                "Basic ZGVtbzpwYXNz", "Authorization: Basic YTpi", "OTP ４２１３６９", "4111 1111 1111 1111", "sk-" + "fixture123456", "１２３４５６", "to\u200Bken=test")
            for (value in samples) {
                chat.saveDraft("superseded-local-twin-draft", null)
                assertFails { chat.saveDraft(value, null) }
                assertEquals("", chat.draft().body)
                assertFails { chat.send(value) }
            }
            assertTrue(chat.page().entries.isEmpty())
            assertFalse(file.readBytes().toString(Charsets.ISO_8859_1).contains("superseded-local-twin-draft"))
            assertFalse(File(file.path + "-wal").exists())
            assertFalse(File(file.path + "-journal").exists())
            val q = chat.send("What is the password?")
            assertFails { chat.send("example", q) }
            assertFails { chat.saveDraft("example", q) }
            chat.send("How do I change a password safely?")
            val reference = "Reference 41111111-1111-4111-8111-111111111111"
            assertFails { chat.send(reference + " card 4111 1111 1111 1111") }
            for (policy in listOf(reference, "What are the basic rules?", "We teach basic mathematics.", "Your password is case-sensitive.", "The API key is generated in Settings.")) {
                chat.saveDraft(policy, null)
                chat.send(policy)
                assertFails { chat.send(policy + "\nToken=fixture") }
            }
            chat.send("4432 1098 7654 3210")
        }
    }

    @Test fun importRejectsSensitiveDraftPairsSourceNamesAndEdits() {
        PhoneTwinChat(File(temp.root, "sensitive-import.sqlite")).use { chat ->
            for (question in listOf("What is the passcode?", "Mã đăng nhập là gì?", "Password", "What is the recovery phrase?", "What is the private key?", "What is the client secret?", "What is the security code?", "What is the recovery code?")) {
                assertFails { chat.saveImportDraft(PhoneTwinChat.ImportDraft(transcript = question + "\nA: synthetic")) }
                assertEquals("", chat.importDraft().transcript)
                assertFails { chat.importLessons("safe.md", listOf(question to "synthetic")) }
            }
            val draft = PhoneTwinChat.ImportDraft(transcript = "safe fragment")
            chat.saveImportDraft(draft)
            assertFails { chat.saveImportDraft(draft.copy(transcript = "OTP: 123456")) }
            assertEquals(PhoneTwinChat.ImportDraft(), chat.importDraft())
            assertFails { chat.importLessons("safe.md", listOf("Office?" to "North", "What is the password?" to "example")) }
            assertFails { chat.importLessons("token=value.txt", listOf("Office?" to "North")) }
            assertTrue(chat.importedSources().isEmpty())
            val id = chat.send("Q: Office?\nA: North")
            chat.approve(id, true)
            assertFails { chat.editAnswer(id, "4111-1111-1111-1111") }
            assertFails { chat.saveProfile("OTP: 123456", false) }
            assertFalse(chat.exportLessons().contains("4111"))
        }
    }

    @Test fun privateProfileEditingExportPauseAndDeleteAfterReopening() {
        val file = File(temp.root, "profile.sqlite")
        PhoneTwinChat(file).use { chat ->
            val id = chat.send("Q: Who?\nA: Ana")
            chat.saveProfile("Home", false)
            chat.approve(id, true)
            chat.send("Who?")
            chat.editAnswer(id, "Binh")
            assertNull(chat.page().entries.last().recalled)
            chat.approve(id, true)
            chat.importLessons("note.txt", listOf("When?" to "Tomorrow"))
            chat.send("Q: Hidden?\nA: Private")
            val exported = org.json.JSONObject(chat.exportLessons())
            assertEquals("Home",exported.getString("name"))
            val lessons = exported.getJSONArray("lessons")
            assertEquals(listOf("Binh","Tomorrow"), List(lessons.length()) { lessons.getJSONObject(it).getString("answer") }.sorted())
            chat.saveProfile("Home", true)
        }
        PhoneTwinChat(file).use { chat ->
            assertTrue(chat.profile().paused)
            assertNull(chat.page().entries.first { it.text == "Who?" }.recalled)
            assertFails { chat.exportLessons() }
            assertFails { chat.send("Who?") }
            assertFails { chat.approve(1, true) }
            assertFails { chat.importLessons("later", listOf("Q" to "A")) }
            chat.saveDraft("draft", null)
            chat.deleteTwin()
        }
        PhoneTwinChat(file).use { chat ->
            assertTrue(chat.page().entries.isEmpty())
            assertTrue(chat.importedSources().isEmpty())
            assertEquals("", chat.profile().name)
            assertEquals("", chat.draft().body)
        }
    }

    @Test fun importDraftSurvivesRestartAndConflictingSourcesWithdrawIndependently() {
        val file = File(temp.root, "draft.sqlite")
        val draft = PhoneTwinChat.ImportDraft("Where?\nNorth", "file.md", "Where?", "North", listOf("Where?" to "North"))
        PhoneTwinChat(file).use { it.saveImportDraft(draft) }
        PhoneTwinChat(file).use { chat ->
            assertEquals(draft, chat.importDraft())
            assertTrue(chat.importedSources().isEmpty())
            assertFails { chat.importLessons("invalid", listOf("Where?" to "North", "Where?" to "South")) }
            assertEquals(draft, chat.importDraft())
            chat.importLessons("north.md", listOf("Where?" to "North"))
            assertEquals(PhoneTwinChat.ImportDraft(), chat.importDraft())
            chat.importLessons("south.md", listOf("Where?" to "South"))
            chat.send("Where?")
            assertNull(chat.page().entries.last().recalled)
            val sources = chat.importedSources().associate { (id, name) -> name to id }
            chat.withdrawImport(sources.getValue("north.md"))
            assertEquals("South", chat.page().entries.last().recalled)
            chat.withdrawImport(sources.getValue("south.md"))
            assertNull(chat.page().entries.last().recalled)
            chat.saveImportDraft(draft)
            chat.saveImportDraft(PhoneTwinChat.ImportDraft())
            assertEquals(PhoneTwinChat.ImportDraft(), chat.importDraft())
        }
    }

    @Test fun importedSourcesRemainSeparateFromChatAndWithdrawAtomically() {
        val file = File(temp.root, "import.sqlite")
        PhoneTwinChat(file).use { chat ->
            chat.send("Where?")
            chat.saveDraft("unfinished", null)
            assertFails { chat.importLessons("notes.md", listOf("Where?" to "wrong", "Where?" to "partial")) }
            assertTrue(chat.importedSources().isEmpty())
            chat.importLessons("notes.md", listOf("Where?" to "Hà Nội", "When?" to "Tomorrow"))
            assertEquals("unfinished", chat.draft().body)
        }
        PhoneTwinChat(file).use { chat ->
            assertNull(chat.page().entries.last().recalled)
            chat.send("Where?")
            assertEquals("Hà Nội", chat.page().entries.last().recalled)
            val (source, name) = chat.importedSources().single()
            assertEquals("notes.md", name)
            assertEquals(listOf("Hà Nội", "Tomorrow"), chat.importedExcerpts(source).map { it.second })
            chat.withdrawImport(source)
            assertNull(chat.page().entries.last().recalled)
            assertTrue(chat.importedSources().isEmpty())
        }
    }

    @get:Rule val temp = TemporaryFolder()

    @Test fun approvalAmbiguityAndWithdrawalSurviveRestart() {
        val file = File(temp.root, "chat.sqlite")
        val source = PhoneTwinChat(file).use { chat ->
            val id = chat.send("Hỏi: Ở đâu?\nĐáp: Hà Nội")
            chat.send("Ở đâu?")
            assertNull(chat.page().entries.last().recalled)
            chat.approve(id, true)
            id
        }
        PhoneTwinChat(file).use { chat ->
            assertEquals("Hà Nội", chat.page().entries.last().recalled)
            val conflict = chat.send("Q: Ở đâu?\nA: Khác")
            assertNull(chat.page().entries.first { it.text == "Ở đâu?" }.recalled)
            chat.remove(conflict)
            chat.approve(source, false)
            assertNull(chat.page().entries.last().recalled)
            chat.approve(source, true)
            chat.remove(source)
            assertNull(chat.page().entries.last().recalled)
        }
    }

    @Test fun replySourceControlsRecallAndDeletion() {
        PhoneTwinChat(File(temp.root, "chat.sqlite")).use { chat ->
            assertFails { chat.send("Here", 999) }
            val text = "Dòng một\nDòng hai？"
            val question = chat.send(text)
            val answer = chat.send("Ở đây", question)
            assertFails { chat.send("Not a question", answer) }
            chat.send(text)
            chat.approve(answer, true)
            assertEquals("Ở đây", chat.page().entries.last().recalled)
            chat.remove(question)
            val page = chat.page()
            assertEquals(2, page.entries.size)
            assertFalse(page.entries.first().candidate)
            assertNull(page.entries.last().recalled)
        }
    }

    @Test fun draftSurvivesUnlockAndCannotAttachToDeletedQuestion() {
        val file = File(temp.root, "chat.sqlite")
        PhoneTwinChat(file).use { chat ->
            val id = chat.send("Where?")
            chat.saveDraft("Still typing", id)
            assertEquals("Where?", chat.draft().prompt)
            chat.remove(id)
        }
        PhoneTwinChat(file).use { chat ->
            val saved = chat.draft()
            assertEquals("Still typing", saved.body)
            assertNull(saved.prompt)
            assertFails { chat.send(saved.body, saved.parent) }
            assertEquals(saved.body, chat.draft().body)
            chat.send(saved.body)
            assertEquals("", chat.draft().body)
        }
    }

    @Test fun boundedPagesRetainOldEvidence() {
        PhoneTwinChat(File(temp.root, "chat.sqlite")).use { chat ->
            assertFails { chat.send("a".repeat(2001)) }
            chat.approve(chat.send("Q: Project?\nA: One"), true)
            repeat(1200) { chat.send("Message $it") }
            chat.send("Project?")
            var page = chat.page()
            assertEquals("One", page.entries.last().recalled)
            val ids = mutableSetOf<Long>()
            while (true) {
                assertTrue(page.entries.size <= PhoneTwinChat.PAGE_SIZE)
                page.entries.forEach { assertTrue(ids.add(it.id)) }
                if (!page.hasOlder) break
                page = chat.page(page.entries.first().id)
            }
            assertEquals(1202, ids.size)
        }
    }

    @Test fun migratesChatAndImportKeysFromOriginalQuestionsOnlyOnce() = runBlocking {
        val path = File(temp.root, "legacy-keys.db")
        val question = "ما السعر؟ ؟"
        val other = "ما التكلفة؟؟"
        PhoneTwinChat(path).use { chat ->
            chat.approve(chat.send("Q: $question\nA: 19 USD"), true)
            chat.importLessons("prior", listOf(other to "29 USD"))
            chat.memory.add("twin", com.openmausbot.companion.core.DeviceSource("twin", "old", "skill", "Old price"))
            chat.memory.add("twin",com.openmausbot.companion.core.DeviceSource("twin","Thai","document","ขนมปลา 50"))
        }
        android.database.sqlite.SQLiteDatabase.openOrCreateDatabase(path, null).use { db ->
            db.execSQL("UPDATE device_terms SET terms='ขนมปลา'")
            db.execSQL("UPDATE chat SET lesson_key='ما السعر'")
            db.execSQL("UPDATE import_lessons SET lesson_key=question")
            db.version = 0
        }
        val caller = Thread.currentThread()
        repeat(2) { attempt ->
            PhoneTwinChat.open {
                assertTrue(Thread.currentThread() !== caller)
                path
            }.use { chat ->
                android.database.sqlite.SQLiteDatabase.openOrCreateDatabase(path, null).use { db ->
                    assertEquals(2, db.version)
                }
                assertEquals("19 USD", chat.approvedAnswer(question))
                assertEquals("29 USD", chat.approvedAnswer("ما التكلفة"))
                assertEquals("ขนมปลา 50",chat.memory.recall("twin","ราคาขนมปลาเท่าไร?").first().text)
                assertTrue(chat.memory.recall("twin", question, true).isEmpty())
                assertTrue(chat.memory.recall("twin", other, true).isEmpty())
            }
            if (attempt == 0) android.database.sqlite.SQLiteDatabase.openOrCreateDatabase(path, null).use { db ->
                assertEquals(2,db.version)
                for (table in listOf("chat", "import_lessons")) {
                    db.execSQL("CREATE TRIGGER watch_$table BEFORE UPDATE OF lesson_key ON $table BEGIN SELECT RAISE(ABORT,'repeated reindex'); END")
                }
            }
        }
    }
}
