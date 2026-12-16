// Modified for StartupBot; original copyright and license retained.
import SwiftUI

struct RoutineDayPicker: View {
    let locale: Locale
    @Binding var selected: Set<Int>

    struct Day: Identifiable {
        let id: Int
        let letter: String
        let name: String
    }

    static func days(_ locale: Locale) -> [Day] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = locale
        return (0..<7).map { offset in
            let day = (calendar.firstWeekday - 1 + offset) % 7
            return Day(
                id: day,
                letter: calendar.veryShortStandaloneWeekdaySymbols[day],
                name: calendar.standaloneWeekdaySymbols[day]
            )
        }
    }

    var body: some View {
        let days = Self.days(locale)
        ViewThatFits(in: .horizontal) {
            row(days)
            VStack(spacing: 6) {
                row(Array(days.prefix(4)))
                row(Array(days.suffix(3)))
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 62), spacing: 4)]) {
                buttons(days)
            }
        }
        .frame(maxWidth: .infinity)
    }

    private func row(_ days: [Day]) -> some View {
        HStack(spacing: 4) { buttons(days) }.fixedSize(horizontal: true, vertical: false)
    }

    private func buttons(_ days: [Day]) -> some View {
        ForEach(days) { day in
            Button {
                if selected.contains(day.id) { selected.remove(day.id) } else { selected.insert(day.id) }
            } label: {
                Text(verbatim: day.letter)
                    .font(.body.weight(.semibold))
                    .padding(.horizontal, 5)
                    .frame(minWidth: 44, minHeight: 44)
                    .background((selected.contains(day.id) ? Color.accentColor : Color.secondary).opacity(0.15), in: Capsule())
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(selected.contains(day.id) ? Color.accentColor : Color.secondary)
            .accessibilityLabel(Text(verbatim: day.name))
            .accessibilityAddTraits(selected.contains(day.id) ? .isSelected : [])
        }
    }
}
