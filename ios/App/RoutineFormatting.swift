// Modified for StartupBot.
import CompanionCore
import Foundation

enum RoutineFormatting {
    static func duration(_ minutes: Int, locale: Locale) -> String {
        Duration.seconds(Int64(minutes) * 60)
            .formatted(.units(allowed: [.hours, .minutes], width: .abbreviated, zeroValueUnits: .hide).locale(locale))
    }

    static func date(_ stamp: Double, locale: Locale) -> String {
        Date(timeIntervalSince1970: stamp / 1_000)
            .formatted(.dateTime.year().month(.abbreviated).day().hour().minute().locale(locale))
    }

    static func clock(_ raw: String?, locale: Locale) -> String {
        guard let raw else { return "—" }
        let pieces = raw.split(separator: ":")
        guard pieces.count == 2, let hours = Int(pieces[0]), let minutes = Int(pieces[1]),
              (0..<24).contains(hours), (0..<60).contains(minutes) else { return raw }
        var style = Date.FormatStyle.dateTime.hour().minute().locale(locale)
        // The paired computer owns this wall time. A phone time-zone conversion would move the run.
        style.timeZone = .gmt
        return Date(timeIntervalSince1970: Double(hours * 3600 + minutes * 60)).formatted(style)
    }

    static func status(_ value: String) -> String {
        switch value {
        case "running": AppLanguage.message("Running")
        case "completed": AppLanguage.message(LocalizedStringResource("Completed", table: "RoutineRun"))
        case "waiting": AppLanguage.message(LocalizedStringResource("Needs you", table: "RoutineRun"))
        case "failed": AppLanguage.message("Failed")
        case "missed": AppLanguage.message("Missed")
        case "cancelled": AppLanguage.message("Cancelled")
        default: value
        }
    }
}

extension RoutineSchedule {
    func summary(locale: Locale) -> String {
        switch type {
        case .once:
            guard let at else { return AppLanguage.message("One time · date unavailable") }
            return RoutineFormatting.date(at, locale: locale)
        case .unknown:
            // Keep non-editable calendar schedules read-only even when the preset is recognizable.
            if let parts = expression?.components(separatedBy: " "), parts.count == 5,
               let minute = Int(parts[0]), (0...59).contains(minute), let hour = Int(parts[1]), (0...23).contains(hour),
               parts[2] == "*", parts[3] == "*", let timeZone, TimeZone(identifier: timeZone) != nil,
               let days = ["*": Array(0...6), "1-5": Array(1...5), "0,6": [0, 6]][parts[4]] {
                let preset = RoutineSchedule.daily(time: String(format: "%02d:%02d", hour, minute), weekdays: days)
                return preset.summary(locale: locale) + " · " + timeZone
            }
            return AppLanguage.message("Newer schedule")
        case .interval:
            guard let everyMinutes, (5...1440).contains(everyMinutes) else {
                return AppLanguage.message("Interval unavailable")
            }
            let duration = RoutineFormatting.duration(everyMinutes, locale: locale)
            let cadence = AppLanguage.message("Every \(duration)")
            guard let anchorAt else { return cadence }
            let start = RoutineFormatting.date(Double(anchorAt), locale: locale)
            return cadence + " · " + AppLanguage.message("Starting \(start)")
        case .daily:
            var calendar = Calendar(identifier: .gregorian)
            calendar.locale = locale
            let selected = Set(weekdays ?? [])
            let days = (0..<7).map { (calendar.firstWeekday - 1 + $0) % 7 }.filter(selected.contains)
            let labels = days.map { calendar.shortStandaloneWeekdaySymbols[$0] }
            let dayText = days.count == 7 ? AppLanguage.message("Every day")
                : labels.formatted(.list(type: .and, width: .narrow).locale(locale))
            let clock = RoutineFormatting.clock(time, locale: locale)
            return dayText.isEmpty ? clock : dayText + " · " + clock
        }
    }
}
