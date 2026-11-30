pub(super) type Point = (i32, i32);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[derive(Default)]
pub(super) struct Gesture {
    pub origin: Option<Point>,
    last_distance: i64,
}

impl Rect {
    fn contains(self, (x, y): Point) -> bool {
        (self.left..self.right).contains(&x) && (self.top..self.bottom).contains(&y)
    }

    fn distance_squared(self, (x, y): Point) -> i64 {
        let dx = i64::from(x - x.clamp(self.left, self.right - 1));
        let dy = i64::from(y - y.clamp(self.top, self.bottom - 1));
        dx * dx + dy * dy
    }
}

impl Gesture {
    pub fn press(&mut self, origin: Point, pet: Rect) {
        self.origin = (!pet.contains(origin)).then_some(origin);
        self.last_distance = pet.distance_squared(origin);
    }

    pub fn approach(
        &mut self,
        cursor: Point,
        pet: Rect,
        threshold: i32,
        near: i32,
    ) -> Option<Point> {
        let origin = self.origin?;
        let travel = (cursor.0 - origin.0).abs().max((cursor.1 - origin.1).abs());
        let distance = pet.distance_squared(cursor);
        let approaching = distance < self.last_distance || distance == 0;
        self.last_distance = distance;
        if travel < threshold || distance > i64::from(near).pow(2) || !approaching {
            return None;
        }
        self.origin.take()
    }
}

pub(super) fn destination(
    origin: Point,
    cursor: Point,
    pet: Rect,
    work: Rect,
    gap: i32,
) -> Option<Point> {
    let w = pet.right - pet.left;
    let h = pet.bottom - pet.top;
    if w <= 0 || h <= 0 || w > work.right - work.left || h > work.bottom - work.top {
        return None;
    }
    let (cx, cy) = cursor;
    let (ox, oy) = origin;
    let horizontal_drag = (cx - ox).abs() >= (cy - oy).abs();
    // Rank four work-area-clamped placements. Prefer leaving the selection rectangle and
    // moving sideways to the drag direction, then minimize the physical displacement.
    let candidates = [
        (pet.left, cy - h - gap, true),
        (pet.left, cy + gap, true),
        (cx - w - gap, pet.top, false),
        (cx + gap, pet.top, false),
    ];
    candidates
        .into_iter()
        .filter_map(|(x, y, vertical_move)| {
            let x = x.clamp(work.left, work.right - w);
            let y = y.clamp(work.top, work.bottom - h);
            let moved = Rect { left: x, top: y, right: x + w, bottom: y + h };
            if (x, y) == (pet.left, pet.top)
                || moved.distance_squared(cursor) < i64::from(gap).pow(2)
            {
                return None;
            }
            let intersects_selection = x <= ox.max(cx)
                && x + w > ox.min(cx)
                && y <= oy.max(cy)
                && y + h > oy.min(cy);
            let sideways = vertical_move == horizontal_drag;
            let distance = i64::from(x - pet.left).pow(2) + i64::from(y - pet.top).pow(2);
            Some(((intersects_selection, !sideways, distance), (x, y)))
        })
        .min_by_key(|(score, _)| *score)
        .map(|(_, point)| point)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PET: Rect = Rect { left: 350, top: 260, right: 550, bottom: 460 };
    const WORK: Rect = Rect { left: 0, top: 0, right: 900, bottom: 700 };

    #[test]
    fn hover_click_and_pet_drag_stay_put() {
        let mut gesture = Gesture::default();
        assert_eq!(gesture.approach((352, 300), PET, 8, 24), None);
        gesture.press((347, 300), PET);
        assert_eq!(gesture.approach((350, 301), PET, 8, 24), None);
        gesture.press((360, 300), PET);
        assert_eq!(gesture.approach((410, 350), PET, 8, 24), None);
        gesture.press((344, 300), PET);
        assert_eq!(gesture.approach((334, 300), PET, 8, 24), None);
    }

    #[test]
    fn external_drag_only_triggers_once() {
        let mut gesture = Gesture::default();
        let start = (75, 360);
        gesture.press(start, PET);
        assert_eq!(gesture.approach((220, 360), PET, 8, 24), None);
        assert_eq!(gesture.approach((334, 360), PET, 8, 24), Some(start));
        assert_eq!(gesture.approach((360, 360), PET, 8, 24), None);
        gesture.press(start, PET);
        assert_eq!(gesture.approach((400, 360), PET, 8, 24), Some(start));
    }

    #[test]
    fn displacement_clears_selection_and_continuing_drag() {
        let horizontal = destination((50, 360), (341, 360), PET, WORK, 50).unwrap();
        assert_eq!(horizontal.0, PET.left);
        assert!(horizontal.1 + 200 <= 310 || horizontal.1 >= 410);
        let vertical = destination((450, 10), (450, 252), PET, WORK, 50).unwrap();
        assert_eq!(vertical.1, PET.top);
        assert!(vertical.0 + 200 <= 400 || vertical.0 >= 500);
    }

    #[test]
    fn negative_origin_and_taskbar_are_respected() {
        let work = Rect { left: -1200, top: -200, right: 0, bottom: 620 };
        let pet = Rect { left: -205, top: 410, right: -5, bottom: 610 };
        let (x, y) = destination((-990, 590), (-221, 590), pet, work, 55).unwrap();
        assert!((-1200..=-200).contains(&x) && (-200..=420).contains(&y));
        assert!(y + 200 <= 535);
        assert_eq!(destination((-990, 590), (-221, 590), pet, pet, 55), None);
    }

    #[test]
    fn hidpi_threshold_and_diagonal_approach() {
        let mut gesture = Gesture::default();
        let origin = (338, 248);
        gesture.press(origin, PET);
        assert_eq!(gesture.approach((350, 260), PET, 16, 52), None);
        assert_eq!(gesture.approach((354, 264), PET, 16, 52), Some(origin));
    }

    #[test]
    fn returning_drag_yields_when_it_approaches_again() {
        let origin = (346, 320);
        let mut gesture = Gesture::default();
        gesture.press(origin, PET);
        assert_eq!(gesture.approach((200, 320), PET, 8, 24), None);
        assert_eq!(gesture.approach((332, 320), PET, 8, 24), Some(origin));
    }

    #[test]
    fn every_candidate_fits_across_edges_and_corners() {
        for x in [0, 170, 500, 700] {
            for y in [0, 195, 390, 500] {
                let pet = Rect { left: x, top: y, right: x + 200, bottom: y + 200 };
                for (dx, dy) in [(-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (1, 1)] {
                    let cursor = (x + 100 + 95 * dx, y + 100 + 95 * dy);
                    let origin = (cursor.0 + 400 * dx, cursor.1 + 400 * dy);
                    let (left, top) = destination(origin, cursor, pet, WORK, 54).unwrap();
                    let moved = Rect { left, top, right: left + 200, bottom: top + 200 };
                    assert!(left >= WORK.left && moved.right <= WORK.right);
                    assert!(top >= WORK.top && moved.bottom <= WORK.bottom);
                    assert!(moved.distance_squared(cursor) >= 54 * 54);
                }
            }
        }
    }
}
